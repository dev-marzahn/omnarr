export type AppBuild = { id: string; files: readonly string[] };
export type Browser = { caches: CacheStorage; fetch: typeof fetch };
export type OutliveAnswer = (work: Promise<unknown>) => void;

export type KeptApp = {
  store(): Promise<void>;
  removeOlder(): Promise<void>;
  file(request: Request): Promise<Response>;
  page(request: Request, outliveAnswer: OutliveAnswer): Promise<Response>;
};

const CACHE_PREFIX = 'omnarr-app-';
const PAGE = '/';
export const PAGE_WITHIN_MS = 1_000;

const oldestFirst = async (caches: CacheStorage) => (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX));

const remove = (caches: CacheStorage, names: string[]) => Promise.all(names.map((name) => caches.delete(name)));

export const removeKeptApps = async (caches: CacheStorage) => remove(caches, await oldestFirst(caches));

async function removeKeptAppsBefore(cacheName: string, caches: CacheStorage): Promise<void> {
  const names = await oldestFirst(caches);
  if (names.includes(cacheName)) await remove(caches, names.slice(0, names.indexOf(cacheName)));
}

const isFromStoppedServer = ({ status }: Response) => status === 404 || status >= 500;

export function keptApp({ id, files }: AppBuild, { caches, fetch }: Browser): KeptApp {
  const cacheName = `${CACHE_PREFIX}${id}`;

  async function keepPage(page: Response): Promise<boolean> {
    const isThisBuild = page.ok && (await page.clone().text()).includes(id);
    if (isThisBuild) await (await caches.open(cacheName)).put(PAGE, page);
    return isThisBuild;
  }

  const kept = (path: string, options?: MultiCacheQueryOptions) => caches.match(path, { ignoreVary: true, ...options }).catch(() => undefined);

  return {
    async store() {
      if (!(await keepPage(await fetch(PAGE, { cache: 'no-store' })))) throw new Error('The server already has another build');
      await (await caches.open(cacheName)).addAll([...files]);
    },
    removeOlder: () => removeKeptAppsBefore(cacheName, caches),
    file: async (request) => (await kept(new URL(request.url).pathname)) ?? fetch(request),
    async page(request, outliveAnswer) {
      const answer = fetch(request);
      outliveAnswer(answer.then((page) => keepPage(page.clone())).catch(() => undefined));
      const working = answer.then(
        (page) => (isFromStoppedServer(page) ? undefined : page),
        () => undefined,
      );
      const tooLate = new Promise<undefined>((resolve) => setTimeout(resolve, PAGE_WITHIN_MS));
      return (await Promise.race([working, tooLate])) ?? (await kept(PAGE, { cacheName })) ?? answer;
    },
  };
}
