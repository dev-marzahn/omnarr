import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PlaybackProfileDetail } from '@omnarr/contracts';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { fromRelease, toRelease, type Release } from './releases.ts';
import {
  ADMIN,
  after,
  afterRestore,
  compose,
  down,
  exportSnapshot,
  finishSetup,
  PROJECT,
  rows,
  setEnv,
  up,
  useRelease,
  waitFor,
  writeBackup,
  type Deployment,
} from './stack.ts';
import { adminCalls, PAGE_MS, signedInAdmin, signedInViewer, subscribeToSeasonOne, type Viewer } from './viewer.ts';

const TV_USER_AGENT = 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 Chrome/131.0.0.0 OmnarrTV/1.0';
const TV_VIEWPORT = { width: 1920, height: 1080 };
const SCREENSHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'artifacts', 'tv');
const HARBOUR_LIGHTS = '900001';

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
  previousRelease = await fromRelease();
  currentRelease = toRelease();
  useRelease(previousRelease);
  d = await up();
  browser = await chromium.launch();
}, 1_800_000);

afterAll(async () => {
  await tvContext?.close();
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

async function saveShot(page: Page, name: string): Promise<void> {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, name) });
}

async function openTvPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(PAGE_MS);
  await page.goto('/watch');
  return page;
}

async function readDeviceCode(page: Page): Promise<string> {
  await page.getByRole('heading', { name: 'Sign in with your phone', exact: true }).waitFor();
  let matched = '';
  await expect
    .poll(
      async () => {
        matched = (await page.locator('[data-tv-code-value]').textContent())?.trim() ?? '';
        return matched;
      },
      { timeout: PAGE_MS },
    )
    .toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  return matched;
}

async function approveOnPhone(viewer: Viewer, code: string, options: { deviceName?: string; screenshot?: string } = {}): Promise<void> {
  const phone = await signedInViewer(browser, d, viewer);
  await phone.goto('/link');
  await phone.getByLabel('TV code').fill(code);
  await phone.getByRole('button', { name: 'Continue', exact: true }).click();
  await phone.getByText(`Sign in a TV as ${viewer.username}?`, { exact: true }).waitFor();
  if (options.deviceName) {
    await phone.getByLabel('TV name').fill(options.deviceName);
  }
  await phone.getByRole('button', { name: 'Sign in', exact: true }).click();
  await phone.getByText(`${viewer.username} is signed in on the TV.`, { exact: true }).waitFor();
  if (options.screenshot) await saveShot(phone, options.screenshot);
  await phone.close();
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
      const a = active.getBoundingClientRect();
      const b = target.getBoundingClientRect();
      const dx = b.left - a.left;
      const dy = b.top - a.top;
      if (dy < -1) return 'ArrowUp';
      if (Math.abs(dx) > 1) return dx > 0 ? 'ArrowRight' : 'ArrowLeft';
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
  await saveShot(adminPage, '07-playback-migrated.png');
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
  await saveShot(tvPage, '01-tv-code.png');

  await approveOnPhone(VIEWER_ONE, code, { deviceName: 'Living room', screenshot: '02-link-approved.png' });

  await waitForTvHomeAs(tvPage, VIEWER_ONE.username);
  await saveShot(tvPage, '03-tv-home-first-viewer.png');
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
  await approveOnPhone(VIEWER_TWO, secondCode);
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
  await saveShot(tvPage, '04-tv-who-picker.png');

  const aliceId = await aliceTile.getAttribute('data-tv-viewer');
  const bobId = await bobTile.getAttribute('data-tv-viewer');
  expect(aliceId).toBeTruthy();
  expect(bobId).toBeTruthy();

  await movePickerFocusByKeys(tvPage, `[data-tv-viewer="${aliceId}"]`);
  await tvPage.keyboard.press('Enter');
  await tvPage.waitForURL((url) => url.pathname === '/tv/pin');
  await tvPage.getByRole('heading', { name: VIEWER_ONE.username, exact: true }).waitFor();
  await saveShot(tvPage, '05-tv-pin.png');

  await enterPinByKeys(tvPage, WRONG_PIN);
  await tvPage.getByRole('alert').filter({ hasText: 'Wrong PIN.' }).waitFor();
  expect(new URL(tvPage.url()).pathname).toBe('/tv/pin');
  await saveShot(tvPage, '06-tv-pin-wrong.png');

  await enterPinByKeys(tvPage, ALICE_PIN);
  await waitForTvHomeAs(tvPage, VIEWER_ONE.username);

  await tvPage.close();
  tvPage = await openTvPage(tvContext);
  await tvPage.waitForURL((url) => url.pathname === '/tv/who');
  await movePickerFocusByKeys(tvPage, `[data-tv-viewer="${bobId}"]`);
  await tvPage.keyboard.press('Enter');
  await waitForTvHomeAs(tvPage, VIEWER_TWO.username);
}, 180_000);
