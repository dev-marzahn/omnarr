import { randomBytes } from 'node:crypto';

import type { PlaybackDraft, PlaybackProfileDetail } from '@omnarr/contracts';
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
  seriesLibrary,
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

test('the TV layout activates for OmnarrTV/ and ?tv=1, scales 1080p to 720p, and drives watch pages by D-pad', async (ctx) => {
  after(ctx, 'the Admin creates a Viewer', 'S01E02 is published');

  const desktop = await signedInViewer(browser, d, VIEWER);
  await desktop.goto('/watch');
  await desktop.getByRole('heading', { name: 'Home', exact: true }).waitFor();
  expect(await desktop.locator('[data-tv-layout="true"]').count()).toBe(0);
  await desktop.close();

  const uaContext = await browser.newContext({
    baseURL: d.webUrl,
    viewport: { width: 1920, height: 1080 },
    userAgent: 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 Chrome/131.0.0.0 OmnarrTV/1.0',
  });
  const uaPage = await uaContext.newPage();
  await uaPage.goto('/login');
  await uaPage.getByLabel('Username').fill(VIEWER.username);
  await uaPage.getByLabel('Password', { exact: true }).fill(VIEWER.password);
  await uaPage.getByRole('button', { name: 'Sign in' }).click();
  await uaPage.waitForURL((url) => url.pathname === '/watch');
  await uaPage.locator('[data-tv-layout="true"]').waitFor();
  await uaContext.close();

  const page = await signedInViewer(browser, d, VIEWER);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/watch?tv=1');
  await page.locator('[data-tv-screen="home"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('tv-card'));

  const metrics1080 = await page.evaluate(() => {
    const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const active = document.activeElement as HTMLElement;
    const rect = active.getBoundingClientRect();
    const minText = Math.min(
      ...Array.from(document.querySelectorAll('[data-tv-screen="home"] p, [data-tv-screen="home"] h2'))
        .map((el) => parseFloat(getComputedStyle(el).fontSize))
        .filter((size) => size > 0),
    );
    return { rootFont, left: rect.left, top: rect.top, minText };
  });
  expect(metrics1080.rootFont).toBeCloseTo(16, 1);
  expect(metrics1080.minText).toBeGreaterThanOrEqual(23.5);
  expect(metrics1080.left).toBeGreaterThanOrEqual(96);
  expect(metrics1080.top).toBeGreaterThanOrEqual(54);

  await page.setViewportSize({ width: 1280, height: 720 });
  const metrics720 = await page.evaluate(() => {
    const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const active = document.activeElement as HTMLElement;
    const rect = active.getBoundingClientRect();
    return { rootFont, left: rect.left, top: rect.top };
  });
  expect(metrics720.rootFont).toBeCloseTo(16 * (2 / 3), 1);
  expect(metrics720.left).toBeGreaterThanOrEqual(64);
  expect(metrics720.top).toBeGreaterThanOrEqual(36);
  await page.setViewportSize({ width: 1920, height: 1080 });

  await page.keyboard.press('ArrowLeft');
  await page.getByRole('dialog', { name: 'Menu' }).waitFor();
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Home');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Library');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Playback languages');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Playback languages' }).waitFor();
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('tv-menu-item'))).toBe(true);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Playback languages');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Sign out of this TV');
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').waitFor();
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Cancel');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Sign out');
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Cancel');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('[role="alertdialog"]') === null);
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Sign out of this TV');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('[role="dialog"][aria-label="Menu"]') === null);
  expect(await page.evaluate(() => document.activeElement?.classList.contains('tv-card'))).toBe(true);

  await page.evaluate(() => {
    document.activeElement?.remove();
  });
  await page.waitForFunction(() => document.activeElement !== null && document.activeElement !== document.body);

  await page.keyboard.press('ArrowLeft');
  await page.getByRole('dialog', { name: 'Menu' }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('[data-tv-screen="library"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('tv-card'));

  await page.keyboard.press('ArrowUp');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('All');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Series');
  await page.keyboard.press('ArrowUp');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('searchbox');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Harbour');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'searchbox');
  expect(new URL(page.url()).pathname).toBe('/watch/library');
  await page.keyboard.press('Escape');
  await page.locator('[data-tv-screen="home"]').waitFor();

  const backPreventedOnFirstCard = await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(backPreventedOnFirstCard).toBe(false);

  await page.keyboard.press('Enter');
  await page.locator('[data-tv-screen="title"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('tv-btn'));
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toContain('Season');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('tv-card'))).toBe(true);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.locator('[data-tv-screen="episode"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('tv-btn'));
  await page.keyboard.press('Escape');
  await page.locator('[data-tv-screen="title"]').waitFor();

  const { query, mutation } = adminCalls(d);
  const { libraryId } = await seriesLibrary(d);
  const profile = await query<PlaybackProfileDetail>('api/playback:get', { libraryId });
  const draft: PlaybackDraft =
    profile.mode === 'custom'
      ? { mode: 'custom', target: profile.target, keepOriginal: profile.keepOriginal, rungs: [720] }
      : {
          mode: 'devices',
          devices: profile.devices,
          ...(profile.maxHeightOverride === undefined ? {} : { maxHeightOverride: profile.maxHeightOverride }),
          keepOriginal: profile.keepOriginal,
          rungs: [720],
        };
  await mutation('api/playback:update', { libraryId, draft });
  await waitFor(
    'the 720p rung for S01E01',
    async () =>
      rows<{ unitId: string; kind: string; height?: number }>(d.env, 'fileVersions').find(
        (row) => row.kind === 'rung' && row.unitId === published.unitId && row.height === 720,
      ),
    60_000,
    500,
  );

  await page.goto(`/watch/play/${published.unitId}?at=0&tv=1`);
  await page.locator('[data-tv-screen="player"]').waitFor();
  await pausedOnceItPlays(page);

  await page.getByRole('button', { name: 'Play' }).waitFor();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Play');
  await page.keyboard.press('ArrowUp');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('slider');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Play');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Audio and subtitles');
  await page.keyboard.press('Enter');
  await page.getByRole('menu', { name: 'Audio and subtitles' }).waitFor();
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Off');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).not.toBe('Off');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('[role="menu"][aria-label="Audio and subtitles"]') === null);
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Audio and subtitles');

  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toMatch(/^Auto/);
  await page.keyboard.press('Enter');
  await page.getByRole('menu', { name: 'Picture' }).waitFor();
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Auto');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('1080p');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('720p');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('[role="menu"][aria-label="Picture"]') === null);
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('720p');

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('[aria-label="Play"]') === null);
  expect(new URL(page.url()).pathname).toBe(`/watch/play/${published.unitId}`);
  await page.keyboard.press('Escape');
  await page.waitForURL((url) => !url.pathname.startsWith('/watch/play/'));

  await page.goto(`/watch/play/${secondEpisode.unitId}?at=0&tv=1`);
  await page.locator('[data-tv-screen="player"]').waitFor();
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video !== null && !video.paused && Number.isFinite(video.duration);
  });
  await page.keyboard.press('ArrowLeft');
  await page.getByText('−10 s', { exact: true }).waitFor();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Pause' }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.getByRole('menu', { name: 'Audio and subtitles' }).waitFor();
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('English · Stereo');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Japanese · Stereo');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  expect(new URL(page.url()).pathname).toBe(`/watch/play/${secondEpisode.unitId}`);
  await page.keyboard.press('Escape');
  await page.waitForURL((url) => !url.pathname.startsWith('/watch/play/'));

  await page.goto(`/watch/play/${published.unitId}?at=0&tv=1`);
  await page.locator('[data-tv-screen="player"]').waitFor();
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video !== null && !video.paused && Number.isFinite(video.duration);
  });
  await page.locator('video').evaluate((video: HTMLVideoElement) => {
    video.currentTime = video.duration - 0.3;
  });
  await page.locator('[data-tv-screen="end"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Play now');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Cancel');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Play next episode');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Back');
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => !url.pathname.startsWith('/watch/play/'));

  await page.route('**/v1/file/**', (route) => route.abort());
  await page.goto(`/watch/play/${published.unitId}?at=0&tv=1`);
  await page.locator('[data-tv-screen="player"]').waitFor();
  await page.getByRole('button', { name: 'Back' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Back');
  await page.keyboard.press('Escape');
  await page.waitForURL((url) => !url.pathname.startsWith('/watch/play/'));
  await page.unroute('**/v1/file/**');
  await page.close();
}, 180_000);
