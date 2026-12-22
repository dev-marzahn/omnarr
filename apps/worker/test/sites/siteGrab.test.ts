// A grab from a definition indexer: `download.submit` with
// a `siteUrl` source runs the definition's download block through the engine,
// paced, and submits the .torrent or magnet it found as any other grab does.
import type { DownloadSubmitPayload, LeasedJob, SiteConfig, StorageSpace } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import type { SitesBackend } from '../../src/convex.ts';
import { downloadSubmitHandler } from '../../src/jobs/downloadSubmit.ts';
import { indexerHandler } from '../../src/jobs/indexer.ts';
import { ClientRuntimeStore } from '../../src/runtime/clientRuntime.ts';
import { JobFailure } from '../../src/runtime/lease.ts';
import { SitePacing } from '../../src/sites/pacing.ts';
import { FakeDownloadClient } from '../fakeDownloadClient.ts';
import { LANTERN_YML, variant } from './fixtures.ts';
import { POST_LOGIN, privateYml } from './privateSite.ts';

const INFO = 'd6:lengthi5e4:name5:a.mkv12:piece lengthi16384e6:pieces20:ABCDEFGHIJKLMNOPQRSTe';
const TORRENT = `d4:info${INFO}e`;
// printf '%s' "$INFO" | shasum
const HASH = 'ff8eec90e746a1d8a797c6deaab27b40c8dd87e5';

const DOWNLOAD_YML = `${LANTERN_YML}
download:
  selectors:
    - selector: a.get
      attribute: href
`;

const CONFIG: SiteConfig = {
  indexerId: 'ix1' as SiteConfig['indexerId'],
  name: 'Lantern',
  definitionId: 'lanternsite',
  sha256: 'sha-dl',
  yaml: DOWNLOAD_YML,
  baseUrl: 'https://lantern.test/',
  settings: {},
};

const plenty = { freeBytes: 1e12, device: '1' };
const storage = async (): Promise<StorageSpace> => ({ downloads: plenty, staging: plenty, originals: plenty, ladder: plenty, series: plenty, movies: plenty });
const ctx = { signal: new AbortController().signal, progress: () => {} };

const SUBMIT_JOB_ID = 'submit-job-1' as LeasedJob['jobId'];
const SEARCH_JOB_ID = 'search-job-1' as LeasedJob['jobId'];

const job = (url: string, jobId: LeasedJob['jobId'] = SUBMIT_JOB_ID, leaseEpoch = 2): LeasedJob => ({
  jobId,
  class: 'download.submit',
  leaseEpoch,
  payload: {
    class: 'download.submit',
    grabId: 'grab1' as DownloadSubmitPayload['grabId'],
    downloadId: 'dl1' as DownloadSubmitPayload['downloadId'],
    source: { kind: 'siteUrl', url, indexerId: CONFIG.indexerId },
    correlationTag: 'grab1',
    category: 'platform-series',
    indexerName: 'Lantern',
  } satisfies DownloadSubmitPayload,
});

let qbittorrent: FakeDownloadClient;
let runtime: ClientRuntimeStore;
let paced: number;
let fetched: string[];
let sentHeaders: Record<string, Record<string, string>>;
let arrivals: number[];
let pages: Record<string, () => Response>;

const validLeases = [
  { jobId: SUBMIT_JOB_ID, leaseEpoch: 2 },
  { jobId: SEARCH_JOB_ID, leaseEpoch: 1 },
];

const sites = (slot: { waitMs: number } | { skip: true } = { waitMs: 0 }): SitesBackend => ({
  reservePacing: async () => {
    paced++;
    return slot;
  },
  siteConfig: async ({ jobId, leaseEpoch, indexerId }) =>
    validLeases.some((lease) => lease.jobId === jobId && lease.leaseEpoch === leaseEpoch) && indexerId === CONFIG.indexerId ? CONFIG : null,
  definitionFile: async () => null,
  upsertDefinitions: async () => undefined,
  finishDefinitionSync: async () => ({ supported: 0, unsupported: 0, pending: 0 }),
});

const siteFetch = async (url: string, init: RequestInit) => {
  fetched.push(url);
  sentHeaders[url] = init.headers as Record<string, string>;
  arrivals.push(performance.now());
  const page = pages[url];
  if (!page) return new Response('not found', { status: 404 });
  return page();
};

const siteWith = (config: Partial<SiteConfig>): SitesBackend => ({ ...sites(), siteConfig: async () => ({ ...CONFIG, ...config }) });

const handler = (backend = sites(), pacing = new SitePacing(0)) =>
  downloadSubmitHandler({
    clients: { qbittorrent },
    runtime,
    storage,
    fetch: async () => {
      throw new Error('the release fetch is not used for a siteUrl');
    },
    sites: { backend, fetch: siteFetch, pacing },
  });

const settled = async <T>(running: Promise<T>) => {
  await vi.runAllTimersAsync();
  return await running;
};

const LANTERN_INTERVAL_MS = 3000;

function slotsAsTheBackendHandsThemOut(): SitesBackend {
  let nextAt = 0;
  return {
    ...sites(),
    reservePacing: async () => {
      paced++;
      const now = performance.now();
      const slot = Math.max(now, nextAt);
      nextAt = slot + LANTERN_INTERVAL_MS;
      return { waitMs: slot - now };
    },
  };
}

beforeEach(() => {
  qbittorrent = new FakeDownloadClient('qbittorrent');
  runtime = new ClientRuntimeStore();
  runtime.markConfigured('qbittorrent');
  paced = 0;
  fetched = [];
  sentHeaders = {};
  arrivals = [];
  pages = {
    'https://lantern.test/torrent/7': () => new Response('<a class="get" href="/files/7.torrent">get</a>'),
    'https://lantern.test/files/7.torrent': () => new Response(TORRENT),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('download.submit with a siteUrl', () => {
  test("the details page's link is fetched through the engine, paced, and its torrent submitted", async () => {
    vi.useFakeTimers();
    expect(await settled(handler()(job('https://lantern.test/torrent/7'), ctx))).toEqual({ class: 'download.submit', clientRef: HASH });
    expect(fetched).toEqual(['https://lantern.test/torrent/7', 'https://lantern.test/files/7.torrent']);
    expect(paced).toBe(2);
    expect(qbittorrent.items).toEqual([
      expect.objectContaining({ release: { kind: 'torrentFile', bytes: new TextEncoder().encode(TORRENT), infoHash: HASH } }),
    ]);
  });

  test('a search whose request reached the site late still leaves the full interval before the grab reaches it', async () => {
    vi.useFakeTimers();
    const backend = slotsAsTheBackendHandsThemOut();
    const pacing = new SitePacing(0);
    const slowToArrive = async (url: string, init: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 149));
      return await siteFetch(url, init);
    };
    const searchJob: LeasedJob = {
      jobId: SEARCH_JOB_ID,
      class: 'indexer',
      leaseEpoch: 1,
      payload: {
        class: 'indexer',
        action: 'search',
        indexerId: CONFIG.indexerId,
        request: { fn: 'search', q: 'Lantern', categories: [], limit: 100, offset: 0 },
      },
    };
    await settled(indexerHandler({ backend, fetch: slowToArrive, pacing, log: () => {} })(searchJob, ctx));
    await settled(handler(backend, pacing)(job('https://lantern.test/torrent/7'), ctx));

    expect(fetched).toEqual([
      'https://lantern.test/search/Lantern?cat=3&order=added',
      'https://lantern.test/torrent/7',
      'https://lantern.test/files/7.torrent',
    ]);
    const gaps = arrivals.slice(1).map((at, i) => at - arrivals[i]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(LANTERN_INTERVAL_MS);
  });

  test('a details page that offers a magnet submits the magnet', async () => {
    pages['https://lantern.test/torrent/7'] = () => new Response('<a class="get" href="magnet:?xt=urn:btih:ff8eec90e746a1d8a797c6deaab27b40c8dd87e5">m</a>');
    expect(await handler()(job('https://lantern.test/torrent/7'), ctx)).toEqual({ class: 'download.submit', clientRef: HASH });
    expect(qbittorrent.items[0]!.release).toMatchObject({ kind: 'magnet' });
  });

  test('a link on a host outside the definition is refused, as a bad release', async () => {
    const error = await handler()(job('https://elsewhere.test/torrent/7'), ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JobFailure);
    expect((error as JobFailure).code).toBe('releaseFileInvalid');
    expect(fetched).toEqual([]);
  });

  test('a details page whose link points into the stack is refused', async () => {
    pages['https://lantern.test/torrent/7'] = () => new Response('<a class="get" href="http://qbittorrent:8080/api/v2/app/shutdown">x</a>');
    const error = await handler()(job('https://lantern.test/torrent/7'), ctx).catch((e: unknown) => e);
    expect((error as JobFailure).code).toBe('releaseFileInvalid');
    expect(fetched).toEqual(['https://lantern.test/torrent/7']);
  });

  test("a .torrent on another host is fetched without the site's cookies or the user's settings", async () => {
    vi.useFakeTimers();
    const yaml = `${variant(LANTERN_YML, 'settings:\n', 'settings:\n  - name: apikey\n    type: text\n    label: API key\n')}
download:
  headers:
    Authorization: ["Bearer {{ .Config.apikey }}"]
    X-Client: ["lantern"]
  selectors:
    - selector: a.get
      attribute: href
`;
    pages = {
      'https://lantern.test/torrent/7': () =>
        new Response('<a class="get" href="https://cache.test/7.torrent">get</a>', { headers: { 'set-cookie': 'sid=abc; Path=/' } }),
      'https://cache.test/7.torrent': () => new Response(TORRENT),
      'https://lantern.test/torrent/8': () => new Response('<a class="get" href="/files/8.torrent">get</a>'),
      'https://lantern.test/files/8.torrent': () => new Response(TORRENT),
    };
    const grab = handler(
      siteWith({ indexerId: 'ix-private' as SiteConfig['indexerId'], sha256: 'sha-private', yaml, settings: { apikey: 'k3y-of-the-user' } }),
    );

    expect(await settled(grab(job('https://lantern.test/torrent/7'), ctx))).toEqual({ class: 'download.submit', clientRef: HASH });
    expect(sentHeaders['https://cache.test/7.torrent']).toEqual({ 'user-agent': expect.any(String), 'x-client': 'lantern' });

    qbittorrent.items.length = 0;
    await settled(grab(job('https://lantern.test/torrent/8'), ctx));
    expect(sentHeaders['https://lantern.test/files/8.torrent']).toMatchObject({ cookie: 'sid=abc', authorization: 'Bearer k3y-of-the-user' });
  });

  test('a page cannot send the request before the download, with its inputs, to another host', async () => {
    const yaml = `${DOWNLOAD_YML}  before:
    pathselector:
      selector: a.thanks
      attribute: href
    inputs:
      id: "7"
`;
    pages['https://lantern.test/torrent/7'] = () =>
      new Response('<a class="thanks" href="http://qbittorrent:8080/thanks">t</a><a class="get" href="/files/7.torrent">g</a>');
    const error = await handler(siteWith({ sha256: 'sha-before', yaml }))(job('https://lantern.test/torrent/7'), ctx).catch((e: unknown) => e);
    expect((error as JobFailure).code).toBe('releaseFileInvalid');
    expect(fetched).toEqual(['https://lantern.test/torrent/7']);
  });

  test('a site that times out or is challenged may pass on retry (releaseFetchFailed); a refused slot too', async () => {
    pages['https://lantern.test/torrent/7'] = () => new Response('<title>DDOS-GUARD</title>', { status: 503 });
    expect(((await handler()(job('https://lantern.test/torrent/7'), ctx).catch((e: unknown) => e)) as JobFailure).code).toBe('releaseFetchFailed');
    expect(((await handler(sites({ skip: true }))(job('https://lantern.test/torrent/7'), ctx).catch((e: unknown) => e)) as JobFailure).code).toBe(
      'releaseFetchFailed',
    );
  });

  test('a rejected login may pass on retry, since the release is not at fault', async () => {
    pages['https://lantern.test/takelogin.php'] = () => new Response('<div class="error">Wrong password</div>');
    const backend = siteWith({ sha256: 'sha-login', yaml: privateYml(POST_LOGIN), settings: { username: 'member', password: 'wrong' } });
    expect(((await handler(backend)(job('https://lantern.test/get/7.torrent'), ctx).catch((e: unknown) => e)) as JobFailure).code).toBe('releaseFetchFailed');
    expect(fetched).toEqual(['https://lantern.test/takelogin.php']);
  });

  test('a removed indexer fails the grab as a bad release', async () => {
    const backend = { ...sites(), siteConfig: async () => null };
    expect(((await handler(backend)(job('https://lantern.test/torrent/7'), ctx).catch((e: unknown) => e)) as JobFailure).code).toBe('releaseFileInvalid');
  });
});
