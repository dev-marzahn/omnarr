import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Markers, PlaybackProfileDetail } from '@omnarr/contracts';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { fromRelease, toRelease, type Release } from './releases.ts';
import {
  ADMIN,
  after,
  afterRestore,
  compose,
  connectWorker,
  down,
  exec,
  exportSnapshot,
  finishSetup,
  freePort,
  PROJECT,
  rows,
  setEnv,
  up,
  useRelease,
  waitFor,
  writeBackup,
  type Deployment,
} from './stack.ts';
import {
  adminCalls,
  approveOnPhone,
  importScannedFolder,
  PAGE_MS,
  readDeviceCode,
  saveShot,
  signedInAdmin,
  subscribeToSeasonOne,
  switchableBackend,
  unitsOf,
  type Viewer,
} from './viewer.ts';

const TV_FROM_COMMIT = '9d9ec897';
const TV_USER_AGENT = 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 Chrome/131.0.0.0 OmnarrTV/1.0';
const TV_VIEWPORT = { width: 1920, height: 1080 };
const HARBOUR_LIGHTS = '900001';
const MOVIE_FOLDER = 'The Quiet Orchard (2020)';
const SEEK_SLACK_SECONDS = 4;
const SEEK_LINE_DISTANCE = /^[+−]?\d+ s$/;

const makeViewer = (username: string): Viewer => ({ username, password: `e2e-${username}-${randomBytes(8).toString('hex')}` });
const VIEWER_ONE = makeViewer('tv_alice');
const VIEWER_TWO = makeViewer('tv_bob');
const ALICE_PIN = '2580';
const WRONG_PIN = '1111';

let d: Deployment;
let previousRelease: Release;
let currentRelease: Release;
let browser: Browser;
let tvContext: BrowserContext;
let tvPage: Page;

beforeAll(async () => {
  previousRelease = await fromRelease(TV_FROM_COMMIT);
  currentRelease = toRelease();
  useRelease(previousRelease);
  d = await up({ env: { OMNARR_JELLYFIN_PORT: String(await freePort()) } });
  browser = await chromium.launch();
}, 1_800_000);

afterAll(async () => {
  await tvContext?.close();
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

async function openTvPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(PAGE_MS);
  await page.goto('/watch');
  return page;
}

async function waitForTvHomeAs(page: Page, username: string): Promise<void> {
  await page.waitForURL((url) => url.pathname === '/watch');
  await page.locator('[data-tv-layout="true"]').waitFor();
  await page.locator(`aside[aria-label="Navigation rail"] [aria-label="${username}"]`).waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('tv-card'));
}

async function activateTvMenuItem(page: Page, label: string): Promise<void> {
  await page.waitForFunction(() => document.activeElement?.classList.contains('tv-card'));
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('dialog', { name: 'Menu' }).waitFor();
  for (let step = 0; step < 10; step++) {
    const active = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    if (active === label) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('ArrowDown');
  }
  throw new Error(`TV menu item not reached by keys: ${label}`);
}

async function movePinFocusToDigit(page: Page, digit: string): Promise<void> {
  for (let step = 0; step < 12; step++) {
    const key = await page.evaluate((targetDigit) => {
      const active = document.activeElement;
      if (active?.getAttribute('data-tv-pin-key') === targetDigit) return null;
      const target = document.querySelector(`[data-tv-pin-key="${targetDigit}"]`);
      if (!(active instanceof HTMLElement) || !(target instanceof HTMLElement)) {
        throw new Error(`Missing active or target PIN key for ${targetDigit}`);
      }
      const dx = target.offsetLeft - active.offsetLeft;
      if (target.offsetTop < active.offsetTop) return 'ArrowUp';
      if (dx !== 0) return dx > 0 ? 'ArrowRight' : 'ArrowLeft';
      return 'ArrowDown';
    }, digit);
    if (key === null) return;
    const before = await page.evaluate(() => document.activeElement?.getAttribute('data-tv-pin-key'));
    await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-tv-pin-key'))).not.toBe(before);
  }
  throw new Error(`PIN focus did not reach ${digit}`);
}

async function enterPinByKeys(page: Page, pin: string): Promise<void> {
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-tv-pin-key'));
  for (const digit of pin) {
    await movePinFocusToDigit(page, digit);
    await page.keyboard.press('Enter');
  }
}

async function movePickerFocusByKeys(page: Page, targetSelector: string): Promise<void> {
  await page.waitForFunction(() => document.activeElement?.classList.contains('tv-tile'));
  const delta = await page.evaluate((selector) => {
    const tiles = Array.from(document.querySelectorAll('.tv-tile'));
    const currentIndex = tiles.findIndex((tile) => tile === document.activeElement);
    const targetIndex = tiles.findIndex((tile) => tile.matches(selector));
    if (currentIndex === -1 || targetIndex === -1) return null;
    return targetIndex - currentIndex;
  }, targetSelector);
  if (delta === null) throw new Error(`Picker tile not found for selector: ${targetSelector}`);
  const key = delta > 0 ? 'ArrowRight' : 'ArrowLeft';
  for (let i = 0; i < Math.abs(delta); i++) {
    await page.keyboard.press(key);
  }
  await page.locator(`${targetSelector}[data-tv-focused="true"]`).waitFor();
}

test('a pre-epic profile ticking Jellyfin Android and Fire TV, restored from a backup of the previous release, migrates to Android phone, Android TV and Fire TV with target unchanged', async () => {
  const { query, mutation } = adminCalls(d);
  const { library: movies } = await query<{ library: { libraryId: string } }>('api/library:list', { kind: 'movies' });
  const initial = await query<PlaybackProfileDetail>('api/playback:get', { libraryId: movies.libraryId });
  await mutation('api/playback:update', {
    libraryId: movies.libraryId,
    draft: {
      mode: 'devices',
      devices: ['jellyfinAndroid', 'jellyfinFireTv'],
      keepOriginal: initial.keepOriginal,
      ...(initial.rungs === undefined ? {} : { rungs: initial.rungs }),
    },
  });
  const beforeRestore = await query<PlaybackProfileDetail>('api/playback:get', { libraryId: movies.libraryId });

  const staging = mkdtempSync(join(tmpdir(), 'omnarr-tv-backup-'));
  const snapshotZip = join(staging, 'pre-epic-release.zip');
  try {
    exportSnapshot(d.env, snapshotZip);
    writeBackup('pre-epic-release.zip', snapshotZip);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  compose(['down', '--timeout', '5'], ['test', 'worker']);
  execFileSync('docker', ['volume', 'rm', `${PROJECT}_convex-data`]);
  useRelease(currentRelease);
  setEnv({ CONVEX_RELEASE_SNAPSHOT: '/backups/pre-epic-release.zip' });
  compose(['up', '-d', '--wait'], ['test', 'worker']);
  setEnv({ CONVEX_RELEASE_SNAPSHOT: '' });
  afterRestore(d);
  await waitFor('admin sign-in after restore', async () => {
    await d.admin.signIn(ADMIN.password);
    return true;
  });
  await finishSetup(d);

  const afterMigration = await query<PlaybackProfileDetail>('api/playback:get', { libraryId: movies.libraryId });
  expect(afterMigration.devices).toEqual(['androidPhone', 'androidTv', 'fireTv']);
  expect(afterMigration.target).toEqual(beforeRestore.target);
  expect(rows<{ state: string }>(d.env, 'renditions').filter((row) => row.state === 'pending')).toEqual([]);

  const adminPage = await signedInAdmin(browser, d, { width: 1280, height: 900 });
  await adminPage.goto('/settings/playback/movies');
  await adminPage.getByText('Devices you watch on', { exact: true }).waitFor();

  const cardChecked = async (name: string) =>
    (await adminPage.locator('label', { hasText: name }).getByRole('checkbox').getAttribute('aria-checked')) === 'true';

  expect(await cardChecked('Desktop browser')).toBe(false);
  expect(await cardChecked('Safari')).toBe(false);
  expect(await cardChecked('Android phone')).toBe(true);
  expect(await cardChecked('Android TV')).toBe(true);
  expect(await cardChecked('Fire TV')).toBe(true);
  await saveShot(adminPage, 'tv', '07-playback-migrated.png');
  await adminPage.close();
}, 300_000);

test('the Admin creates two Viewers and subscribes a series for TV Home', async (ctx) => {
  after(ctx, 'a pre-epic profile ticking Jellyfin Android and Fire TV');
  const { action } = adminCalls(d);
  for (const viewer of [VIEWER_ONE, VIEWER_TWO]) {
    const created = await action<unknown>('api/viewers:create', viewer);
    expect(created).toEqual({ viewer: expect.objectContaining({ username: viewer.username, role: 'viewer' }) });
  }
  await subscribeToSeasonOne(d, HARBOUR_LIGHTS);
});

test('a signed-out TV gets a code, a signed-in browser approves it on /link, and the TV lands on home as that Viewer', async (ctx) => {
  after(ctx, 'the Admin creates two Viewers');

  tvContext = await browser.newContext({ baseURL: d.webUrl, viewport: TV_VIEWPORT, userAgent: TV_USER_AGENT });
  tvPage = await openTvPage(tvContext);

  await tvPage.waitForURL((url) => url.pathname === '/tv/code');
  const code = await readDeviceCode(tvPage);
  await tvPage.getByRole('img', { name: 'QR code to sign in on your phone', exact: true }).waitFor();
  await saveShot(tvPage, 'tv', '01-tv-code.png');

  await approveOnPhone(browser, d, VIEWER_ONE, code, { deviceName: 'Living room', screenshot: { scenario: 'tv', name: '02-link-approved.png' } });

  await waitForTvHomeAs(tvPage, VIEWER_ONE.username);
  await saveShot(tvPage, 'tv', '03-tv-home-first-viewer.png');
}, 120_000);

test('keys alone set a PIN, add a second Viewer, and drive the picker and PIN screen after relaunch', async (ctx) => {
  after(ctx, 'a signed-out TV gets a code');

  await activateTvMenuItem(tvPage, 'TV PIN');
  await tvPage.waitForURL((url) => url.pathname === '/tv/pin');
  await tvPage.getByRole('heading', { name: 'New PIN', exact: true }).waitFor();
  await enterPinByKeys(tvPage, ALICE_PIN);
  await tvPage.getByText('Enter it again', { exact: true }).waitFor();
  await enterPinByKeys(tvPage, ALICE_PIN);
  await waitForTvHomeAs(tvPage, VIEWER_ONE.username);

  await activateTvMenuItem(tvPage, 'Switch Viewer');
  await tvPage.waitForURL((url) => url.pathname === '/tv/who');
  await tvPage.getByRole('heading', { name: "Who's watching?", exact: true }).waitFor();
  await movePickerFocusByKeys(tvPage, '[data-tv-picker="add"]');
  await tvPage.keyboard.press('Enter');

  await tvPage.waitForURL((url) => url.pathname === '/tv/code');
  await tvPage.waitForFunction(() => document.activeElement?.hasAttribute('data-tv-code-back'));
  await tvPage.keyboard.press('Enter');
  await tvPage.waitForURL((url) => url.pathname === '/tv/who');
  await tvPage.locator('[data-tv-picker="add"][data-tv-focused="true"]').waitFor();
  await tvPage.keyboard.press('Enter');

  await tvPage.waitForURL((url) => url.pathname === '/tv/code');
  const secondCode = await readDeviceCode(tvPage);
  await approveOnPhone(browser, d, VIEWER_TWO, secondCode);
  await waitForTvHomeAs(tvPage, VIEWER_TWO.username);

  await tvPage.close();
  tvPage = await openTvPage(tvContext);
  await tvPage.waitForURL((url) => url.pathname === '/tv/who');
  await tvPage.getByRole('heading', { name: "Who's watching?", exact: true }).waitFor();
  const aliceTile = tvPage.locator('button.tv-tile', { hasText: VIEWER_ONE.username });
  const bobTile = tvPage.locator('button.tv-tile', { hasText: VIEWER_TWO.username });
  await aliceTile.waitFor();
  await bobTile.waitFor();
  await aliceTile.getByLabel('PIN protected').waitFor();
  await saveShot(tvPage, 'tv', '04-tv-who-picker.png');

  const aliceId = await aliceTile.getAttribute('data-tv-viewer');
  const bobId = await bobTile.getAttribute('data-tv-viewer');
  expect(aliceId).toBeTruthy();
  expect(bobId).toBeTruthy();

  await movePickerFocusByKeys(tvPage, `[data-tv-viewer="${aliceId}"]`);
  await tvPage.keyboard.press('Enter');
  await tvPage.waitForURL((url) => url.pathname === '/tv/pin');
  await tvPage.getByRole('heading', { name: VIEWER_ONE.username, exact: true }).waitFor();
  await tvPage.locator('[data-tv-pin-key="5"][data-tv-focused="true"]').waitFor();
  expect(await tvPage.evaluate(() => document.activeElement?.getAttribute('data-tv-pin-key'))).toBe('5');
  await expect
    .poll(async () => tvPage.locator('[data-tv-pin-key="5"]').evaluate((el) => getComputedStyle(el).backgroundColor), { timeout: PAGE_MS })
    .toBe('rgb(255, 255, 255)');
  await saveShot(tvPage, 'tv', '05-tv-pin.png');

  await enterPinByKeys(tvPage, WRONG_PIN);
  await tvPage.getByRole('alert').filter({ hasText: 'Wrong PIN.' }).waitFor();
  expect(new URL(tvPage.url()).pathname).toBe('/tv/pin');
  await saveShot(tvPage, 'tv', '06-tv-pin-wrong.png');

  await enterPinByKeys(tvPage, ALICE_PIN);
  await waitForTvHomeAs(tvPage, VIEWER_ONE.username);

  await tvPage.close();
  tvPage = await openTvPage(tvContext);
  await tvPage.waitForURL((url) => url.pathname === '/tv/who');
  await movePickerFocusByKeys(tvPage, `[data-tv-viewer="${bobId}"]`);
  await tvPage.keyboard.press('Enter');
  await waitForTvHomeAs(tvPage, VIEWER_TWO.username);
}, 180_000);

const unreachableDialog = (page: Page) => page.getByRole('dialog', { name: "Can't reach omnarr", exact: true });
const unreachableAlert = (page: Page) => page.getByRole('alert').filter({ hasText: "Can't reach omnarr" });
const focusedText = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');

const holdAndroidKey = (page: Page, key: string, keydownsAtMs: number[]) =>
  page.evaluate(
    ({ key, keydownsAtMs }) => {
      const send = (type: 'keydown' | 'keyup') =>
        document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, repeat: false, bubbles: true, cancelable: true }));
      const realNow = Date.now;
      const pressedAt = realNow();
      try {
        for (const heldMs of keydownsAtMs) {
          Date.now = () => pressedAt + heldMs;
          send('keydown');
        }
        send('keyup');
      } finally {
        Date.now = realNow;
      }
    },
    { key, keydownsAtMs },
  );

test('an arrow held on an Android TV, which marks no repeat, moves the focus at the paced rate, and separate presses each move it', async (ctx) => {
  after(ctx, 'keys alone set a PIN');

  await tvPage.waitForFunction(() => document.activeElement?.classList.contains('tv-card'));
  await tvPage.keyboard.press('ArrowLeft');
  const menu = tvPage.getByRole('dialog', { name: 'Menu' });
  await menu.waitFor();
  const focusedEntry = () => menu.getByRole('button').evaluateAll((entries) => entries.indexOf(document.activeElement as HTMLElement));
  await expect.poll(focusedEntry).toBe(0);

  await holdAndroidKey(tvPage, 'ArrowDown', [0, 50, 100]);
  expect(await focusedEntry()).toBe(1);
  await holdAndroidKey(tvPage, 'ArrowDown', [0, 50, 450, 500]);
  expect(await focusedEntry()).toBe(3);
  await tvPage.keyboard.press('ArrowUp');
  await tvPage.keyboard.press('ArrowUp');
  expect(await focusedEntry()).toBe(1);
  await tvPage.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
});

const INTRO = { startSeconds: 100, endSeconds: 165 };
const CHAPTERS = [
  { title: 'Prologue', startSeconds: 0, endSeconds: INTRO.startSeconds },
  { title: 'Intro', ...INTRO },
  { title: 'Orchard', startSeconds: INTRO.endSeconds, endSeconds: 3600 },
];

function chaptersAsFfmpegInput(): string {
  const chapters = CHAPTERS.map(({ title, startSeconds, endSeconds }) => `[CHAPTER]\nTIMEBASE=1/1\nSTART=${startSeconds}\nEND=${endSeconds}\ntitle=${title}\n`);
  return `data:text/plain;base64,${Buffer.from(`;FFMETADATA1\n${chapters.join('')}`).toString('base64')}`;
}

test('an hour-long movie with an intro is imported from the library folder', async (ctx) => {
  after(ctx, 'a pre-epic profile ticking Jellyfin Android and Fire TV');

  await connectWorker(d);
  const path = `/data/library/movies/${MOVIE_FOLDER}`;
  exec('worker', ['mkdir', '-p', path]);
  const picture = ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=5:duration=3600'];
  const sound = ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=3600'];
  const chapters = ['-f', 'ffmetadata', '-i', chaptersAsFfmpegInput()];
  const encoded = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac', '-movflags', '+faststart'];
  exec('worker', ['ffmpeg', '-v', 'error', '-nostdin', ...picture, ...sound, ...chapters, ...encoded, `${path}/${MOVIE_FOLDER}.mp4`]);
  await importScannedFolder(d, 'movies', MOVIE_FOLDER, 1);
  const introOfMovie = () => rows<{ path: string; markers?: Markers }>(d.env, 'files').find((file) => file.path.includes(MOVIE_FOLDER))?.markers?.intro;
  expect(await waitFor('the intro to be found', async () => introOfMovie(), 60_000)).toMatchObject(INTRO);
}, 300_000);

const videoTime = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime);
const pauseButton = (page: Page) => page.getByRole('button', { name: 'Pause', exact: true });

async function secondsMovedBy(page: Page, presses: () => Promise<void>): Promise<number> {
  const from = await videoTime(page);
  await presses();
  return (await videoTime(page)) - from;
}

async function playMovieFrom(page: Page, seconds: number): Promise<void> {
  const movie = rows<{ _id: string; title: string }>(d.env, 'works').find(({ title }) => title === 'The Quiet Orchard')!;
  const [unit] = await unitsOf(d, movie._id);
  await page.goto(`/watch/play/${unit!.unitId}?at=${seconds}`);
  await page.waitForFunction((from) => (document.querySelector('video')?.currentTime ?? 0) > from, seconds);
}

const bufferDuringNextSeek = (page: Page) =>
  page.locator('video').evaluate((video) => video.addEventListener('seeking', () => video.dispatchEvent(new Event('waiting')), { once: true }));

test('with the controls hidden, Skip intro lands without the controls or a seek line, and Right seeks straight after it', async (ctx) => {
  after(ctx, 'keys alone set a PIN', 'an hour-long movie with an intro');

  await playMovieFrom(tvPage, INTRO.startSeconds + 10);
  await expect.poll(() => focusedText(tvPage)).toBe('Skip intro');
  await bufferDuringNextSeek(tvPage);
  await tvPage.keyboard.press('Enter');
  await expect
    .poll(() => videoTime(tvPage), { timeout: PAGE_MS, message: 'Skip intro did not land: the movie does not play on from the end of the intro' })
    .toBeGreaterThan(INTRO.endSeconds);
  expect(await videoTime(tvPage)).toBeLessThan(INTRO.endSeconds + SEEK_SLACK_SECONDS);
  expect(await pauseButton(tvPage).count()).toBe(0);
  expect(await tvPage.getByText(SEEK_LINE_DISTANCE).count()).toBe(0);

  const moved = await secondsMovedBy(tvPage, () => tvPage.keyboard.press('ArrowRight'));
  expect(Math.abs(moved - 10)).toBeLessThan(SEEK_SLACK_SECONDS);
  await tvPage.getByText('+10 s', { exact: true }).waitFor();
  expect(await pauseButton(tvPage).count()).toBe(0);
}, 120_000);

test('with the controls hidden, Left and Right seek press after press and a held one speeds up, while other buffering brings the controls up', async (ctx) => {
  after(ctx, 'keys alone set a PIN', 'an hour-long movie with an intro');

  await playMovieFrom(tvPage, 600);

  const pressFiveTimes = (key: string) => async () => {
    for (let press = 0; press < 5; press++) await tvPage.keyboard.press(key);
  };
  const forward = await secondsMovedBy(tvPage, pressFiveTimes('ArrowRight'));
  await tvPage.getByText('+50 s', { exact: true }).waitFor();
  expect(Math.abs(forward - 50)).toBeLessThan(SEEK_SLACK_SECONDS);
  expect(await pauseButton(tvPage).count()).toBe(0);
  await tvPage.getByText('+50 s', { exact: true }).waitFor({ state: 'detached' });
  const back = await secondsMovedBy(tvPage, pressFiveTimes('ArrowLeft'));
  expect(Math.abs(back + 50)).toBeLessThan(SEEK_SLACK_SECONDS);

  const held = await secondsMovedBy(tvPage, () => holdAndroidKey(tvPage, 'ArrowRight', [0, 50, 2000, 2050, 4000]));
  expect(Math.abs(held - (10 + 30 + 60))).toBeLessThan(SEEK_SLACK_SECONDS);
  const pressedAgain = await secondsMovedBy(tvPage, () => tvPage.keyboard.press('ArrowRight'));
  expect(Math.abs(pressedAgain - 10)).toBeLessThan(SEEK_SLACK_SECONDS);
  expect(await pauseButton(tvPage).count()).toBe(0);
  await saveShot(tvPage, 'tv', '13-tv-seek-line.png');

  await tvPage.getByText(SEEK_LINE_DISTANCE).waitFor({ state: 'detached' });
  expect(await pauseButton(tvPage).count()).toBe(0);
  await tvPage.locator('video').evaluate((video) => video.dispatchEvent(new Event('waiting')));
  await pauseButton(tvPage).waitFor();
}, 120_000);

test('a TV that opens without its server says so, and Try again opens the page with the same Viewer', async (ctx) => {
  after(ctx, 'keys alone set a PIN');

  await tvPage.goto('/watch');
  await waitForTvHomeAs(tvPage, VIEWER_TWO.username);
  const backend = await switchableBackend(tvPage, d);
  await tvPage.addInitScript(() => {
    const shell = window as Window & { OmnarrTV?: { changeServer(): void }; changeServerCalls?: number };
    shell.changeServerCalls = 0;
    shell.OmnarrTV = { changeServer: () => void (shell.changeServerCalls! += 1) };
  });

  backend.fail('refused');
  await tvPage.reload();
  await tvPage.getByText('Connecting to omnarr…', { exact: true }).waitFor();
  await saveShot(tvPage, 'tv', '08-tv-connecting.png');
  await unreachableDialog(tvPage).waitFor();
  await expect.poll(() => focusedText(tvPage)).toBe('Try again');
  await saveShot(tvPage, 'tv', '09-tv-unreachable.png');

  await tvPage.keyboard.press('ArrowRight');
  expect(await focusedText(tvPage)).toBe('Change server');
  await tvPage.keyboard.press('Enter');
  expect(await tvPage.evaluate(() => (window as Window & { changeServerCalls?: number }).changeServerCalls)).toBe(1);

  await tvPage.keyboard.press('ArrowLeft');
  await tvPage.keyboard.press('Enter');
  expect(await focusedText(tvPage)).toBe('Trying…');
  await tvPage.getByText("still doesn't answer").waitFor();
  expect(await focusedText(tvPage)).toBe('Try again');

  backend.recover();
  await tvPage.keyboard.press('Enter');
  await waitForTvHomeAs(tvPage, VIEWER_TWO.username);
  expect(await unreachableDialog(tvPage).count()).toBe(0);
}, 120_000);

test('a TV whose server stops answering during the start gets the message, never the code screen', async (ctx) => {
  after(ctx, 'keys alone set a PIN');

  const [launchPage, codePage] = [await tvContext.newPage(), await tvContext.newPage()];
  const [launchBackend, codeBackend] = [await switchableBackend(launchPage, d), await switchableBackend(codePage, d)];
  launchBackend.fail('viewerCheckSilent');
  codeBackend.fail('refused');
  await Promise.all([launchPage.goto('/watch'), codePage.goto('/tv/code')]);

  await Promise.all([unreachableDialog(launchPage).waitFor(), unreachableDialog(codePage).waitFor()]);
  expect(new URL(launchPage.url()).pathname).toBe('/watch');
  expect(await codePage.getByRole('dialog').count()).toBe(1);
  await expect.poll(() => focusedText(codePage)).toBe('Try again');
  expect(await launchPage.getByRole('button', { name: 'Change server' }).count()).toBe(0);

  launchBackend.recover();
  codeBackend.recover();
  await launchPage.keyboard.press('Enter');
  await launchPage.waitForURL((url) => url.pathname === '/tv/who');
  await launchPage.locator('button.tv-tile', { hasText: VIEWER_TWO.username }).waitFor();
  await readDeviceCode(codePage);
  expect(await codePage.getByRole('dialog').count()).toBe(0);
  await Promise.all([launchPage.close(), codePage.close()]);
}, 120_000);

test('a desktop browser says it cannot reach the server however it is missing, and opens the page once it answers', async (ctx) => {
  after(ctx, 'a pre-epic profile ticking Jellyfin Android and Fire TV');

  await Promise.all(
    (['refused', 'websocketClosed', 'silent'] as const).map(async (outage) => {
      const page = await browser.newPage({ baseURL: d.webUrl });
      const backend = await switchableBackend(page, d);
      backend.fail(outage);
      await page.goto('/login');
      await unreachableAlert(page).waitFor();
      backend.recover();
      await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: PAGE_MS });
      expect(await unreachableAlert(page).count()).toBe(0);
      await page.close();
    }),
  );

  const page = await signedInAdmin(browser, d, { width: 1440, height: 900 });
  const backend = await switchableBackend(page, d);
  backend.fail('refused');
  await page.goto('/settings/playback/movies');
  await unreachableAlert(page).waitFor();
  await saveShot(page, 'tv', '10-desktop-unreachable.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await saveShot(page, 'tv', '11-phone-unreachable.png');

  await page.keyboard.press('Tab');
  expect(await focusedText(page)).toBe('Try again');
  await page.keyboard.press('Enter');
  expect(await focusedText(page)).toBe('Trying…');
  await saveShot(page, 'tv', '12-phone-trying.png');
  await page.getByText("still doesn't answer").waitFor();
  expect(await focusedText(page)).toBe('Try again');

  backend.recover();
  await page.keyboard.press('Enter');
  await page.getByText('Devices you watch on', { exact: true }).waitFor();
  expect(new URL(page.url()).pathname).toBe('/settings/playback/movies');
  await page.close();
}, 120_000);
