import { makeFunctionReference } from 'convex/server';
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test';

import { PRIVY_MEMBER, PRIVY_ON_FILE_HOST, type SitesRequest, starTorrents } from './fakes/sites/server.ts';
import { after, connectWorker, down, killWorker, qbittorrentApi, rows, sitesFake, startWorker, up, waitFor, type Deployment } from './stack.ts';

// oxlint-disable-next-line typescript/no-explicit-any
type Any = any;
const query = (name: string, args: object = {}): Promise<Any> => d.admin.query(makeFunctionReference<'query'>(name), args);
const action = (name: string, args: object): Promise<Any> => d.admin.action(makeFunctionReference<'action'>(name), args);
const mutation = (name: string, args: object): Promise<Any> => d.admin.mutation(makeFunctionReference<'mutation'>(name), args);

type Row = { _id: string } & Record<string, Any>;
type UnitRow = { unitId: string; tmdbSeason?: number; tmdbEpisode?: number; state: string };

/** Lowered from 2 s (OMNARR_TEST_LIMITS), so the spacing is visible without waiting on the production minimum. */
const PACING_MS = 500;
const MINUTE = 60_000;

let d: Deployment;
let indexerId: string;
let workId: string;

const requests = () => sitesFake<SitesRequest[]>('/_fake/requests');
const units = async (ofWork: string): Promise<UnitRow[]> => (await query('api/library:detail', { workId: ofWork })).units;
const unit = async (ofWork: string, episode: number) => (await units(ofWork)).find((row) => row.tmdbSeason === 1 && row.tmdbEpisode === episode)!;
const episodeReady = (ofWork: string, episode: number) =>
  waitFor(`episode ${episode} ready`, async () => ((await unit(ofWork, episode)).state === 'ready' ? true : undefined), 300_000, 2_000);
const definitionRow = (definitionId: string) => rows<Row>(d.env, 'siteDefinitions').find((row) => row.definitionId === definitionId);
const HASH = starTorrents()[0]!.torrent.infoHash;

beforeAll(async () => {
  d = await up({ torrents: { seedGoal: { seedTimeMs: MINUTE } }, limits: { definitionMinIntervalMs: PACING_MS } });
  await connectWorker(d);
}, 900_000);
afterAll(() => {
  if (process.env.E2E_KEEP !== '1') return down();
});

describe('site definitions', () => {
  test('the worker syncs the package at connect: every definition listed, unsupported ones with their reason', async () => {
    const status = await waitFor('the first sync', async () => {
      const value = await query('sites/definitions:status');
      return value?.ok ? value : undefined;
    });
    expect(status).toMatchObject({ ok: true, source: 'sites:4160', supported: 2, unsupported: 1, pending: 0 });
    expect(requests().filter((r) => r.path === '/12/package.zip')).toEqual([expect.objectContaining({ userAgent: expect.stringMatching(/^omnarr\//) })]);
    const catalogue = await query('sites/definitions:list');
    expect(catalogue.map((row: Any) => [row.definitionId, row.support.ok ? 'ok' : row.support.reason])).toEqual([
      ['nyaasi', 'builtIn'],
      ['privy', 'ok'],
      ['starsite', 'ok'],
    ]);
    // The file is stored as fetched, for the engine; the DTO never carries it.
    expect(definitionRow('starsite')).toMatchObject({ source: 'upstream', supported: true });
    expect(catalogue[2]).not.toHaveProperty('yaml');
  });

  test('Star Site is tested in the worker and added with kind definition and the caps its file names', async () => {
    const before = requests().length;
    const tested = await action('api/indexers:testSite', { kind: 'definition', definitionId: 'starsite', settings: { sort: 'seeders' } });
    expect(tested).toMatchObject({
      ok: true,
      kind: 'definition',
      searchModes: expect.arrayContaining([{ mode: 'tv-search', available: true, supportedParams: ['q', 'season', 'ep'] }]),
    });
    expect(requests().slice(before)).toEqual([expect.objectContaining({ path: '/star/latest', query: 'sort=seeders' })]);

    const detail = await action('api/indexers:createSite', { kind: 'definition', definitionId: 'starsite' });
    indexerId = detail.id;
    expect(detail).toMatchObject({
      name: 'Star Site',
      kind: 'definition',
      host: 'sites:4160',
      definitionName: 'Star Site',
      pacingIntervalMs: PACING_MS,
      categories: { series: [5070], movies: [] },
      site: { definitionId: 'starsite', baseUrl: 'http://sites:4160/star/', settings: {}, secretsSet: [] },
    });
    expect(rows<Row>(d.env, 'indexers').find((row) => row._id === indexerId)).toMatchObject({
      kind: 'definition',
      apiKey: '',
      apiUrl: 'http://sites:4160/star/',
    });
    // The relayed jobs are gone once their answer was read.
    expect(rows<Row>(d.env, 'jobs').filter((job) => job.class === 'indexer' && job.status === 'done')).toEqual([]);
  });

  test('a season search reaches the site through the relay, and the grab goes through the download block to ready', async () => {
    const before = requests().length;
    const { library } = await query('api/library:list', { kind: 'series' });
    const anime = (await query('api/releaseProfiles:list')).find((profile: { shippedKey?: string }) => profile.shippedKey === 'anime-1080p');
    ({ workId } = await action('api/library:subscribe', {
      tmdbId: '900002',
      kind: 'series',
      libraryId: library.libraryId,
      releaseProfileId: anime.id,
      seasons: [1],
    }));

    const searched = await waitFor('the season search', async () => {
      const log = requests()
        .slice(before)
        .filter((r) => r.path === '/star/search');
      return log.length >= 1 ? log : undefined;
    });
    expect(searched[0]!.query).toMatch(/^q=Star\+Lantern/);
    const attempt = await waitFor('the attempt to end', async () =>
      rows<Row>(d.env, 'searchAttempts').find((row) => row.workId === workId && row.groupKind === 'animeSeason' && row.state !== 'running'),
    );
    expect(attempt.indexerResults).toEqual([expect.objectContaining({ indexerId, status: 'ok', count: 1 })]);

    // The candidate's link is the details page; the submit hands it to the engine as `siteUrl`.
    const candidate = await waitFor('the candidate', async () =>
      rows<Row>(d.env, 'candidates').find((row) => row.indexerId === indexerId && row.title.includes('Star Lantern - 01')),
    );
    expect(candidate.downloadUrl).toBe('http://sites:4160/star/t/1');
    await waitFor(
      'the .torrent fetched through the download block',
      async () => (requests().some((r) => r.path === '/star/dl/1.torrent') ? true : undefined),
      180_000,
    );
    const grabbed = requests().filter((r) => r.path === '/star/t/1' || r.path === '/star/dl/1.torrent');
    expect(grabbed.map((r) => r.path)).toEqual(['/star/t/1', '/star/dl/1.torrent']);
    expect(grabbed[1]!.at - grabbed[0]!.at).toBeGreaterThanOrEqual(PACING_MS - 50);
    await waitFor('the torrent in qBittorrent', async () => qbittorrentApi<{ hash: string }[]>('torrents/info').find((info) => info.hash === HASH), 180_000);
    await episodeReady(workId, 1);
  });
});

describe('a private tracker with a login form', () => {
  const WRONG_LOGIN = { username: 'stowaway', password: 'Fog&Horn 7' };
  const NEW_PASSWORD = 'Gull&Anchor 9';
  const REFUSAL = 'No member ••• has the password •••.';

  let privyId: string;
  let harbourId: string;

  const loginsIn = (sent: SitesRequest[]) => sent.filter(({ path }) => path === '/privy/takelogin').length;
  const harbourAttempts = () => rows<Row>(d.env, 'searchAttempts').filter((row) => row.workId === harbourId);
  const health = async () => (await query('api/indexers:get', { id: privyId })).health;
  const issues = () => rows<Row>(d.env, 'issues');

  async function forgetSessionsByRestartingWorker(): Promise<void> {
    const connectedAt = async () => (await query('api/system:status')).worker.connectedAt;
    const before = await connectedAt();
    killWorker();
    startWorker();
    await waitFor('the new worker to connect', async () => ((await connectedAt()) > before ? true : undefined), 120_000);
  }

  async function privyResultForMissingEpisode(): Promise<Row> {
    const earlier = new Set(harbourAttempts().map(({ _id }) => _id));
    await mutation('api/units:searchNow', { unitIds: [(await unit(harbourId, 3)).unitId] });
    const ended = async () => harbourAttempts().find((row) => !earlier.has(row._id) && row.state !== 'running');
    const attempt = await waitFor('the search to end', ended, 180_000);
    return attempt.indexerResults.find((result: Row) => result.indexerId === privyId);
  }

  test('Privy refuses a wrong login in its own words, without the login in them, and is added with the right one', async () => {
    const refused = await action('api/indexers:testSite', { kind: 'definition', definitionId: 'privy', settings: WRONG_LOGIN });
    expect(refused).toMatchObject({ ok: false, failure: { kind: 'authRejected', siteMessage: REFUSAL } });

    const site = { kind: 'definition', definitionId: 'privy', settings: PRIVY_MEMBER };
    expect(await action('api/indexers:testSite', site)).toMatchObject({ ok: true, kind: 'definition' });
    const detail = await action('api/indexers:createSite', site);
    privyId = detail.id;
    expect(detail).toMatchObject({ name: 'Privy', health: { status: 'ok' }, site: { settings: {}, secretsSet: ['password', 'username'] } });
  });

  test('a search signs in once and the grabs reach ready, with the session on the site and no cookie on a second host', async (ctx) => {
    after(ctx, 'Privy refuses');
    await forgetSessionsByRestartingWorker();
    const before = requests().length;
    const { library } = await query('api/library:list', { kind: 'series' });
    ({ workId: harbourId } = await action('api/library:subscribe', {
      tmdbId: '900001',
      kind: 'series',
      libraryId: library.libraryId,
      releaseProfileId: library.defaultReleaseProfileId,
      seasons: [1],
    }));
    await episodeReady(harbourId, 1);
    await episodeReady(harbourId, 2);

    const sent = requests().slice(before);
    const steps = sent.filter(({ path }) => path.startsWith('/privy/')).map(({ method, path }) => `${method} ${path}`);
    expect(steps.slice(0, 3)).toEqual(['GET /privy/login', 'POST /privy/takelogin', 'GET /privy/browse']);
    expect(loginsIn(sent)).toBe(1);
    expect(sent.filter(({ path }) => path.endsWith('.torrent')).sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      expect.objectContaining({ host: 'site-files:4160', path: `/files/${PRIVY_ON_FILE_HOST}.torrent`, cookie: '' }),
      expect.objectContaining({ host: 'sites:4160', path: '/privy/dl/1.torrent', cookie: expect.stringMatching(/^sid=/) }),
    ]);
  });

  test('after the site ends the session, the next search signs in once more and still returns its result', async (ctx) => {
    after(ctx, 'a search signs in once');
    const loginsBefore = loginsIn(requests());
    const issuesBefore = issues();
    sitesFake('/_fake/privy/endSessions', 'POST');
    expect(await privyResultForMissingEpisode()).toMatchObject({ status: 'ok', count: 2 });
    expect(loginsIn(requests())).toBe(loginsBefore + 1);
    expect(issues()).toEqual(issuesBefore);
  });

  test('a rejected login shows in the indexer health in the words of the site, until the password is changed', async (ctx) => {
    after(ctx, 'after the site ends the session');
    const issuesBefore = issues();
    sitesFake(`/_fake/privy/changePassword?to=${encodeURIComponent(NEW_PASSWORD)}`, 'POST');
    expect(await privyResultForMissingEpisode()).toMatchObject({ status: 'error', count: 0 });
    expect(await health()).toMatchObject({ status: 'error', detail: { kind: 'authRejected', siteMessage: REFUSAL } });
    expect(issues()).toEqual(issuesBefore);

    await action('api/indexers:update', { id: privyId, patch: { settings: { password: NEW_PASSWORD } } });
    expect(await privyResultForMissingEpisode()).toMatchObject({ status: 'ok', count: 2 });
    const recovered = await health();
    expect(recovered.status).toBe('ok');
    expect(recovered.detail).toBeUndefined();
  });
});
