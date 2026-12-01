import { randomBytes } from 'node:crypto';

import { signStreamToken, StreamClaims, streamPath } from '@omnarr/contracts/stream';
import { makeFunctionReference } from 'convex/server';
import { chromium, type Browser, type Page, type Response } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { after, down, exec, NEWZNAB_KEY, ports, rows, setUpJellyfinThroughProduct, up, waitFor, type Deployment } from './stack.ts';

type Args = Record<string, unknown>;
type SeriesLibrary = { library: { libraryId: string; defaultReleaseProfileId: string } };
type DetailUnit = { unitId: string; tmdbSeason?: number; tmdbEpisode?: number; state: string };
type WatchState = { unitId: string; positionSeconds: number };
type Published = { workId: string; unitId: string };

const VIEWER = { username: 'e2e_viewer', password: `e2e-viewer-${randomBytes(8).toString('hex')}` };
const HARBOUR_LIGHTS = '900001';
const LAMPLIGHT_FERRY = '900011';
const PAGE_MS = 30_000;
const PAUSED_AT_SECONDS = 1.5;
const SAVED_TOLERANCE_SECONDS = 0.25;

let d: Deployment;
let browser: Browser;
let published: Published;
let fileToken: string;

const query = <T>(name: string, args: Args = {}): Promise<T> => d.admin.query(makeFunctionReference<'query', Args, T>(name), args);
const action = <T>(name: string, args: Args): Promise<T> => d.admin.action(makeFunctionReference<'action', Args, T>(name), args);
const streamOrigin = () => `http://127.0.0.1:${ports.stream}`;
const unitsOf = async (workId: string) => (await query<{ units: DetailUnit[] }>('api/library:detail', { workId })).units;

async function subscribeToSeasonOne(tmdbId: string): Promise<string> {
  const { library } = await query<SeriesLibrary>('api/library:list', { kind: 'series' });
  const { workId } = await action<{ workId: string }>('api/library:subscribe', {
    tmdbId,
    kind: 'series',
    libraryId: library.libraryId,
    releaseProfileId: library.defaultReleaseProfileId,
    seasons: [1],
  });
  return workId;
}

beforeAll(async () => {
  d = await up();
  browser = await chromium.launch();
}, 600_000);
afterAll(async () => {
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

async function signedInViewer(): Promise<Page> {
  const page = await browser.newPage({ baseURL: d.webUrl });
  page.setDefaultTimeout(PAGE_MS);
  await page.goto('/login?next=/watch');
  await page.getByLabel('Username').fill(VIEWER.username);
  await page.getByLabel('Password', { exact: true }).fill(VIEWER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/watch');
  return page;
}

const isFileResponse = (response: Response) => response.url().startsWith(`${streamOrigin()}/v1/file/`);
const unitPage = ({ workId, unitId }: Published) => `/watch/${workId}/${unitId}`;

function tokenParts(token: string): { payload: string; signature: string } {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) throw new Error(`Not a signed stream token: ${token}`);
  return { payload, signature };
}

const recordFirstPlayingTime = (page: Page) =>
  page.evaluate(() => {
    delete document.documentElement.dataset.firstPlayingAt;
    const record = (event: Event) => {
      if (!(event.target instanceof HTMLVideoElement)) return;
      document.documentElement.dataset.firstPlayingAt = String(event.target.currentTime);
      document.removeEventListener('playing', record, { capture: true });
    };
    document.addEventListener('playing', record, { capture: true });
  });

const firstPlayingTime = async (page: Page): Promise<number> =>
  Number(await page.waitForFunction(() => document.documentElement.dataset.firstPlayingAt).then((handle) => handle.jsonValue()));

test('the Admin creates a Viewer', async () => {
  const created = await action<unknown>('api/viewers:create', VIEWER);
  expect(created).toEqual({ viewer: expect.objectContaining({ username: VIEWER.username, role: 'viewer' }) });
  expect(await query<unknown>('api/viewers:list')).toEqual(expect.arrayContaining([expect.objectContaining({ username: VIEWER.username })]));
});

test('S01E01 is published', async () => {
  await setUpJellyfinThroughProduct(d);
  await action('api/indexers:create', { name: 'Newznab Main', url: 'http://newznab:4120/api', apiKey: NEWZNAB_KEY, priority: 10 });
  const workId = await subscribeToSeasonOne(HARBOUR_LIGHTS);
  const unit = await waitFor(
    'S01E01 to be ready',
    async () => (await unitsOf(workId)).find((u) => u.tmdbSeason === 1 && u.tmdbEpisode === 1 && u.state === 'ready'),
    600_000,
    1_000,
  );
  published = { workId, unitId: unit.unitId };
}, 1_200_000);

test('the Viewer plays S01E01 from the stream service, and its position survives a reload', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E01 is published');
  const page = await signedInViewer();
  await page.goto(unitPage(published));

  const [response] = await Promise.all([
    page.waitForResponse((candidate) => isFileResponse(candidate) && candidate.status() === 206),
    page.getByRole('link', { name: 'Play', exact: true }).click(),
  ]);
  expect(page.url()).toBe(`${d.webUrl}/watch/play/${published.unitId}?at=0`);
  expect(response.headers()['content-range']).toMatch(/^bytes \d+-\d+\/\d+$/);
  fileToken = response.url().slice(`${streamOrigin()}/v1/file/`.length);

  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video !== null && !video.paused && video.currentTime > 0;
  });
  await page.locator('video').evaluate((video: HTMLVideoElement, at) => {
    video.pause();
    video.currentTime = at;
  }, PAUSED_AT_SECONDS);
  await waitFor(
    'the paused position to be saved',
    async () =>
      rows<WatchState>(d.env, 'watchStates').find(
        (row) => row.unitId === published.unitId && Math.abs(row.positionSeconds - PAUSED_AT_SECONDS) <= SAVED_TOLERANCE_SECONDS,
      ),
    PAGE_MS,
    500,
  );

  await page.goto(unitPage(published));
  const resumeAt = Math.floor(PAUSED_AT_SECONDS);
  const resume = page.getByRole('link', { name: `Resume from 0:${String(resumeAt).padStart(2, '0')}`, exact: true });
  expect(await resume.getAttribute('href')).toBe(`/watch/play/${published.unitId}?at=${resumeAt}`);
  await recordFirstPlayingTime(page);
  await resume.click();
  expect(await firstPlayingTime(page)).toBeGreaterThanOrEqual(resumeAt);
  await page.close();
}, 180_000);

test('the stream service refuses an unsigned and an expired URL', async (ctx) => {
  after(ctx, 'the Viewer plays S01E01');
  const { payload } = tokenParts(fileToken);
  const claims = StreamClaims.parse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
  const secret = exec('stream', ['cat', '/run/omnarr/stream-secrets/stream_signing_secret'], []).trim();
  const expired = await signStreamToken({ ...claims, exp: Date.now() - 1_000 }, secret);
  const forged = `${payload}.${randomBytes(32).toString('base64url')}`;

  const ranged = (token: string) => fetch(`${streamOrigin()}${streamPath('file', token)}`, { headers: { range: 'bytes=0-' } });
  const served = await ranged(fileToken);
  expect(served.status).toBe(206);
  expect(served.headers.get('content-range')).toMatch(/^bytes 0-\d+\/\d+$/);
  await served.body?.cancel();
  expect((await ranged(payload)).status).toBe(403);
  expect((await ranged(forged)).status).toBe(403);
  expect((await ranged(expired)).status).toBe(403);
});

const sectionTitled = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

test('S01E01 played to its end shows watched, and Next up offers S01E02', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E01 is published');
  const page = await signedInViewer();
  await page.goto(`/watch/play/${published.unitId}?at=0`);
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video !== null && !video.paused && Number.isFinite(video.duration);
  });
  await page.locator('video').evaluate((video: HTMLVideoElement) => {
    video.currentTime = video.duration - 1;
  });
  await page.getByText('Marked as watched', { exact: true }).waitFor();

  await page.goto(`/watch/${published.workId}`);
  await page.locator(`#unit-${published.unitId}`).getByText('Watched', { exact: true }).waitFor();

  await page.goto('/watch');
  await sectionTitled(page, 'Next up').getByText('S1 · E2 · Episode 2', { exact: true }).waitFor();
  await page.close();
}, 180_000);

test('the series page shows the cast from TMDB', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E01 is published');
  const page = await signedInViewer();
  await page.goto(`/watch/${published.workId}`);
  const cast = sectionTitled(page, 'Cast');
  await cast.getByText('Tom Hale', { exact: true }).waitFor();
  await cast.getByText('as Arthur Penrose', { exact: true }).waitFor();
  await page.close();
});

test('an episode not aired yet shows its air date and cannot be played', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E01 is published');
  const workId = await subscribeToSeasonOne(LAMPLIGHT_FERRY);
  const unaired = await waitFor(
    'the unaired S01E02 to be listed',
    async () => (await unitsOf(workId)).find((u) => u.tmdbSeason === 1 && u.tmdbEpisode === 2),
    PAGE_MS,
    500,
  );

  const page = await signedInViewer();
  await page.goto(`/watch/${workId}`);
  const row = page.locator(`#unit-${unaired.unitId}`);
  await row.getByText('Airs 1 Jan 2099', { exact: true }).waitFor();
  expect(await row.getByRole('link', { name: /^Play / }).count()).toBe(0);
  await page.close();
}, 120_000);
