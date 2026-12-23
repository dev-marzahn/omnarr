import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { type AppBuild, keptApp, PAGE_WITHIN_MS, removeKeptApps } from '../serviceWorker/keptApp';

const ORIGIN = 'https://omnarr.test';
const pathOf = (request: RequestInfo | URL) => new URL(request instanceof Request ? request.url : request, ORIGIN).pathname;

type Server = { build: AppBuild; address: string; state: 'answers' | 'fails' | 'is gone behind its proxy' | 'refuses' | 'hangs' };

const pageOf = ({ build, address }: Server) => `<script>buildId:"${build.id}",convexUrl:"${address}"</script>`;

function phone(server: Server) {
  const stored = new Map<string, Map<string, Response>>();
  const hanging: (() => void)[] = [];

  async function answer(input: RequestInfo | URL): Promise<Response> {
    if (server.state === 'refuses') throw new TypeError('Failed to fetch');
    if (server.state === 'fails') return new Response('Bad gateway', { status: 502 });
    if (server.state === 'is gone behind its proxy') return new Response('404 page not found', { status: 404 });
    if (server.state === 'hangs') await new Promise<void>((resolve) => hanging.push(resolve));
    const path = pathOf(input);
    if (server.build.files.includes(path)) return new Response(`${server.build.id} ${path}`);
    return path.startsWith('/_nuxt/') ? new Response('Not found', { status: 404 }) : new Response(pageOf(server));
  }

  function cacheOf(files: Map<string, Response>) {
    return {
      put: async (path: string, response: Response) => void files.set(path, response),
      addAll: async (paths: string[]) => {
        const answers = await Promise.all(paths.map(answer));
        if (answers.some(({ ok }) => !ok)) throw new TypeError('Request failed');
        paths.forEach((path, index) => files.set(path, answers[index]!));
      },
    };
  }

  const caches = {
    keys: async () => [...stored.keys()],
    delete: async (name: string) => stored.delete(name),
    open: async (name: string) => cacheOf(stored.get(name) ?? stored.set(name, new Map()).get(name)!),
    match: async (path: string, { cacheName }: MultiCacheQueryOptions = {}) => {
      const searched = [...stored].filter(([name]) => cacheName === undefined || name === cacheName);
      return searched
        .find(([, files]) => files.has(path))?.[1]
        .get(path)
        ?.clone();
    },
  } as unknown as CacheStorage;

  const browser = { caches, fetch: answer as typeof fetch };
  const outliving: Promise<unknown>[] = [];
  return {
    caches,
    workerOf: (build: AppBuild) => keptApp(build, browser),
    opens: async (build: AppBuild) => {
      const page = await keptApp(build, browser).page(new Request(`${ORIGIN}/watch`), (work) => outliving.push(work));
      return page.text();
    },
    loads: async (build: AppBuild, path: string) => {
      const file = await keptApp(build, browser).file(new Request(`${ORIGIN}${path}`));
      return file.text();
    },
    letHangingAnswer: async () => {
      hanging.forEach((resolve) => resolve());
      await Promise.all(outliving);
    },
  };
}

const V1: AppBuild = { id: 'build-one', files: ['/_nuxt/one.js', '/favicon.svg'] };
const V5: AppBuild = { id: 'build-five', files: ['/_nuxt/five.js', '/favicon.svg'] };
const V6: AppBuild = { id: 'build-six', files: ['/_nuxt/six.js', '/favicon.svg'] };
const HOME = 'https://home.test';
const NEW_HOME = 'https://new-home.test';

async function phoneKeeping(build: AppBuild) {
  const server: Server = { build, address: HOME, state: 'answers' };
  const device = phone(server);
  await device.workerOf(build).store();
  return { ...device, server };
}

describe('omnarr kept on a phone', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test.each(['refuses', 'fails', 'is gone behind its proxy'] as const)('opens from the phone when the web server %s', async (state) => {
    const { server, opens, loads } = await phoneKeeping(V1);
    server.state = state;
    expect(await opens(V1)).toBe(pageOf({ ...server, address: HOME }));
    expect(await loads(V1, '/_nuxt/one.js')).toBe('build-one /_nuxt/one.js');
  });

  test('opens from the phone after a second when the web server hangs', async () => {
    const { server, opens } = await phoneKeeping(V1);
    server.state = 'hangs';
    const opened = opens(V1);
    await vi.advanceTimersByTimeAsync(PAGE_WITHIN_MS);
    expect(await opened).toContain(V1.id);
  });

  test('a changed server address is used at once, and kept for the next start without a connection', async () => {
    const { server, opens } = await phoneKeeping(V1);
    server.address = NEW_HOME;
    expect(await opens(V1)).toContain(NEW_HOME);
    server.state = 'refuses';
    await vi.waitFor(async () => expect(await opens(V1)).toContain(NEW_HOME));
  });

  test('a changed server address is kept even when the answer comes too late to be shown', async () => {
    const { server, opens, letHangingAnswer } = await phoneKeeping(V1);
    server.address = NEW_HOME;
    server.state = 'hangs';
    const opened = opens(V1);
    await vi.advanceTimersByTimeAsync(PAGE_WITHIN_MS);
    expect(await opened).toContain(HOME);
    await letHangingAnswer();
    server.state = 'refuses';
    expect(await opens(V1)).toContain(NEW_HOME);
  });

  test("a new release's page never lands among the old release's files", async () => {
    const { server, opens } = await phoneKeeping(V1);
    server.build = V5;
    expect(await opens(V1)).toContain(V5.id);
    server.state = 'refuses';
    expect(await opens(V1)).toContain(V1.id);
  });

  test('a phone that skipped releases gets the newest whole, and drops what it kept before', async () => {
    const { server, caches, workerOf, opens, loads } = await phoneKeeping(V1);
    await caches.open('someone-elses');
    server.build = V5;
    await workerOf(V5).store();
    await workerOf(V5).removeOlder();
    server.state = 'refuses';
    expect(await opens(V5)).toContain(V5.id);
    expect(await loads(V5, '/_nuxt/five.js')).toBe('build-five /_nuxt/five.js');
    await expect(loads(V5, '/_nuxt/one.js')).rejects.toThrow('Failed to fetch');
    expect(await caches.keys()).toEqual(['someone-elses', 'omnarr-app-build-five']);
  });

  test('a release that takes over while a newer one is still being stored leaves the newer one alone', async () => {
    const { server, caches, workerOf, opens, loads, letHangingAnswer } = await phoneKeeping(V1);
    server.build = V5;
    await workerOf(V5).store();

    server.build = V6;
    server.state = 'hangs';
    const storingV6 = workerOf(V6).store();
    await letHangingAnswer();
    await vi.waitFor(async () => expect(await caches.keys()).toContain('omnarr-app-build-six'));
    await workerOf(V5).removeOlder();
    expect(await caches.keys()).toEqual(['omnarr-app-build-five', 'omnarr-app-build-six']);
    await letHangingAnswer();
    await storingV6;
    await workerOf(V6).removeOlder();

    server.state = 'refuses';
    expect(await opens(V6)).toContain(V6.id);
    expect(await loads(V6, '/_nuxt/six.js')).toBe('build-six /_nuxt/six.js');
    expect(await caches.keys()).toEqual(['omnarr-app-build-six']);
  });

  test('a release that is replaced while the phone fetches it is not kept', async () => {
    const { server, workerOf } = await phoneKeeping(V1);
    server.build = V5;
    await expect(workerOf({ id: 'build-four', files: ['/_nuxt/four.js'] }).store()).rejects.toThrow('another build');
  });

  test('a build without the feature removes every kept version and nothing else', async () => {
    const { caches } = await phoneKeeping(V1);
    await caches.open('someone-elses');
    await removeKeptApps(caches);
    expect(await caches.keys()).toEqual(['someone-elses']);
  });
});
