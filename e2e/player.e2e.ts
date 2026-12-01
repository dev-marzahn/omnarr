import { randomBytes } from 'node:crypto';

import { signStreamToken, streamPath } from '@omnarr/contracts/stream';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { after, down, exec, rows, up, waitFor, type Deployment } from './stack.ts';
import {
  adminCalls,
  claimsOf,
  fileTokenOf,
  isFileResponse,
  newViewer,
  PAGE_MS,
  pausedOnceItPlays,
  publishFirstEpisode,
  PUBLISHED_MS,
  signedInViewer,
  streamOrigin,
  subscribeToSeasonOne,
  tokenParts,
  unitPage,
  unitsOf,
  type Published,
} from './viewer.ts';

type WatchState = { unitId: string; positionSeconds: number };

const VIEWER = newViewer();
const LAMPLIGHT_FERRY = '900011';
const PAUSED_AT_SECONDS = 1.5;
const SAVED_TOLERANCE_SECONDS = 0.25;

let d: Deployment;
let browser: Browser;
let published: Published;
let secondEpisode: Published;
let fileToken: string;

beforeAll(async () => {
  d = await up();
  browser = await chromium.launch();
}, 600_000);
afterAll(async () => {
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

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
  const { query, action } = adminCalls(d);
  const created = await action<unknown>('api/viewers:create', VIEWER);
  expect(created).toEqual({ viewer: expect.objectContaining({ username: VIEWER.username, role: 'viewer' }) });
  expect(await query<unknown>('api/viewers:list')).toEqual(expect.arrayContaining([expect.objectContaining({ username: VIEWER.username })]));
});

test(
  'S01E01 is published',
  async () => {
    published = await publishFirstEpisode(d);
  },
  PUBLISHED_MS,
);

test('the Viewer plays S01E01 from the stream service, and its position survives a reload', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E01 is published');
  const page = await signedInViewer(browser, d, VIEWER);
  await page.goto(unitPage(published));

  const [response] = await Promise.all([
    page.waitForResponse((candidate) => isFileResponse(candidate) && candidate.status() === 206),
    page.getByRole('link', { name: 'Play', exact: true }).click(),
  ]);
  expect(page.url()).toBe(`${d.webUrl}/watch/play/${published.unitId}?at=0`);
  expect(response.headers()['content-range']).toMatch(/^bytes \d+-\d+\/\d+$/);
  fileToken = fileTokenOf(response.url());

  await pausedOnceItPlays(page);
  await page.locator('video').evaluate((video: HTMLVideoElement, at) => {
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
  const claims = claimsOf(fileToken);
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

test(
  'S01E02 is published',
  async (ctx) => {
    after(ctx, 'S01E01 is published');
    const ready = await waitFor(
      'S01E02 to be ready',
      async () => (await unitsOf(d, published.workId)).find((u) => u.tmdbSeason === 1 && u.tmdbEpisode === 2 && u.state === 'ready'),
      600_000,
      1_000,
    );
    secondEpisode = { workId: published.workId, unitId: ready.unitId };
  },
  PUBLISHED_MS,
);

test('S01E01 played to its end counts down to S01E02; cancelled, it shows watched, and Next up offers S01E02', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E02 is published');
  const page = await signedInViewer(browser, d, VIEWER);
  await page.goto(`/watch/play/${published.unitId}?at=0`);
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video !== null && !video.paused && Number.isFinite(video.duration);
  });
  await page.locator('video').evaluate((video: HTMLVideoElement) => {
    video.currentTime = video.duration - 1;
  });
  await page.getByText(/^Next episode in \d+$/).waitFor();
  await page.getByText('S1 · E2', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
  expect(page.url()).toBe(`${d.webUrl}/watch/play/${published.unitId}?at=0`);

  await page.goto(`/watch/${published.workId}`);
  await page.locator(`#unit-${published.unitId}`).getByText('Watched', { exact: true }).waitFor();

  await page.goto('/watch');
  await sectionTitled(page, 'Next up').getByText('S1 · E2 · Episode 2', { exact: true }).waitFor();
  await page.close();
}, 180_000);

test('the Viewer switches S01E02 to its second audio track, and the stream service remuxes it', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E02 is published');
  const page = await signedInViewer(browser, d, VIEWER);
  await page.goto(`/watch/play/${secondEpisode.unitId}?at=0`);
  await pausedOnceItPlays(page);

  await page.getByRole('button', { name: 'Audio and subtitles' }).click();
  const menu = page.getByRole('menu', { name: 'Audio and subtitles' });
  expect(await menu.getByRole('group', { name: 'Audio' }).getByRole('menuitemradio').allTextContents()).toEqual(['English · Stereo', 'Japanese · Stereo']);
  const [remux] = await Promise.all([
    page.waitForResponse((candidate) => isFileResponse(candidate) && candidate.request().method() === 'GET' && candidate.status() === 200),
    menu.getByRole('menuitemradio', { name: 'Japanese · Stereo' }).click(),
  ]);
  expect(remux.headers()['content-type']).toBe('video/mp4');
  expect(claimsOf(fileTokenOf(remux.url()))).toMatchObject({ kind: 'file', audio: 2 });
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= HTMLMediaElement.HAVE_CURRENT_DATA);
  expect(await menu.getByRole('menuitemradio', { name: 'Japanese · Stereo' }).getAttribute('aria-checked')).toBe('true');
  await page.close();
}, 180_000);

test('the series page shows the cast from TMDB', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E01 is published');
  const page = await signedInViewer(browser, d, VIEWER);
  await page.goto(`/watch/${published.workId}`);
  const cast = sectionTitled(page, 'Cast');
  await cast.getByText('Tom Hale', { exact: true }).waitFor();
  await cast.getByText('as Arthur Penrose', { exact: true }).waitFor();
  await page.close();
});

test('an episode not aired yet shows its air date and cannot be played', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E01 is published');
  const workId = await subscribeToSeasonOne(d, LAMPLIGHT_FERRY);
  const unaired = await waitFor(
    'the unaired S01E02 to be listed',
    async () => (await unitsOf(d, workId)).find((u) => u.tmdbSeason === 1 && u.tmdbEpisode === 2),
    PAGE_MS,
    500,
  );

  const page = await signedInViewer(browser, d, VIEWER);
  await page.goto(`/watch/${workId}`);
  const row = page.locator(`#unit-${unaired.unitId}`);
  await row.getByText('Airs 1 Jan 2099', { exact: true }).waitFor();
  expect(await row.getByRole('link', { name: /^Play / }).count()).toBe(0);
  await page.close();
}, 120_000);
