import type { LibraryList, ScanImportResponse, ScanRunState, ScanStatus, UnitState } from '@omnarr/contracts';
import { chromium, devices, type Browser, type CDPSession, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { after, connectWorker, down, exec, runInternal, startStreamService, stopStreamService, up, waitFor, type Deployment } from './stack.ts';
import { adminCalls, expectVideoFromPhone, isFileResponse, newViewer, PAGE_MS, pausedOnceItPlays, type Published, signedInViewer, unitsOf } from './viewer.ts';

const VIEWER = newViewer();
const MOVIE = 'The Quiet Orchard';
const MOVIE_FOLDER = `${MOVIE} (2020)`;
const MOVIE_PATH = `/data/library/movies/${MOVIE_FOLDER}/${MOVIE_FOLDER}.mp4`;
const TWENTY_SECONDS_IN_TWENTY_MEGABYTES = [
  '-f lavfi -i testsrc2=size=1280x720:rate=24:duration=20',
  '-f lavfi -i sine=frequency=440:sample_rate=48000:duration=20',
  '-c:v libx264 -preset ultrafast -pix_fmt yuv420p -b:v 8M -minrate 8M -maxrate 8M -bufsize 8M -x264-params nal-hrd=cbr',
  '-c:a aac -ac 2 -metadata:s:a:0 language=eng -movflags +faststart',
].flatMap((group) => group.split(' '));
const PHONE_BYTES_PER_SECOND = 2_000_000;
const UNLIMITED = -1;
const CUT_FROM_PERCENT = 40;
const SECOND_MISS_CONFIRMS_AFTER_MS = 1_000;
const MOST_TABS = 20;
const BESIDE_THE_DIALOG = [200, 20] as const;
const TEST_MS = 180_000;
const ENDED_SCAN_STATES: ScanRunState[] = ['ready', 'failed', 'cancelled'];
const MONITORED_WITH_ITS_FILE_MISSING: UnitState = 'failed';

let d: Deployment;
let browser: Browser;
let phone: Page;
let movie: Published;

beforeAll(async () => {
  d = await up({ limits: { fileMissingConfirmMs: SECOND_MISS_CONFIRMS_AFTER_MS } });
  browser = await chromium.launch();
}, 600_000);
afterAll(async () => {
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

const moviePage = () => `/watch/${movie.workId}`;
const playPage = () => `/watch/play/${movie.unitId}`;

async function endedScanState(): Promise<ScanRunState | undefined> {
  const { run } = await adminCalls(d).query<ScanStatus>('api/scan:status');
  return run && ENDED_SCAN_STATES.includes(run.state) ? run.state : undefined;
}

async function scannedMovie(): Promise<Published> {
  const { query, mutation, action } = adminCalls(d);
  const { scanRunId } = await mutation<{ scanRunId: string }>('api/scan:start', { trigger: 'manual' });
  const scanState = await waitFor('the scan to end', endedScanState, 120_000, 500);
  if (scanState !== 'ready') throw new Error(`The scan ended ${scanState}`);
  const movies = () => query<LibraryList>('api/library:list', { kind: 'movies' });
  const { library } = await movies();
  if (!library) throw new Error('The stack has no movie library');
  const imported = await action<ScanImportResponse>('api/scan:import', {
    scanRunId,
    folders: [{ libraryId: library.libraryId, folder: MOVIE_FOLDER }],
    releaseProfileId: library.defaultReleaseProfileId,
    monitor: true,
  });
  expect(imported).toEqual({ imported: 1, works: 1, failed: [] });
  const [work] = (await movies()).works;
  if (!work) throw new Error('The imported movie is not in the library');
  const unit = await waitFor('the movie to be ready', async () => (await unitsOf(d, work.workId)).find(({ state }) => state === 'ready'), 60_000, 500);
  return { workId: work.workId, unitId: unit.unitId };
}

const limitDownload = (network: CDPSession, downloadThroughput: number) =>
  network.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput, uploadThroughput: UNLIMITED });

type ServedRange = { start: number; totalBytes: number };

function servedRanges(page: Page): ServedRange[] {
  const served: ServedRange[] = [];
  page.on('response', (response) => {
    if (!isFileResponse(response)) return;
    const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(response.headers()['content-range'] ?? '');
    if (range) served.push({ start: Number(range[1]), totalBytes: Number(range[2]) });
  });
  return served;
}

const sha256OfPlayingVideo = (page: Page): Promise<string> =>
  page.locator('video').evaluate(async (video: HTMLVideoElement) => {
    const bytes = await (await fetch(video.currentSrc)).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  });

const usedStorage = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const { usage } = await navigator.storage.estimate();
    if (usage === undefined) throw new Error('The browser does not say how much storage is used');
    return usage;
  });

const libraryFileSha256 = () => exec('worker', ['sha256sum', MOVIE_PATH]).split(' ')[0]!;
const libraryFileBytes = () => Number(exec('worker', ['stat', '-c', '%s', MOVIE_PATH]));

async function playsFromPhone(page: Page): Promise<void> {
  await page.goto(playPage());
  await pausedOnceItPlays(page);
  await expectVideoFromPhone(page);
}

async function playsAndSeeksFromPhone(page: Page): Promise<void> {
  await playsFromPhone(page);
  await page.getByRole('button', { name: 'Forward 10 seconds' }).click();
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video !== null && video.currentTime >= 10 && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  });
  const soughtTo = await page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction((from) => (document.querySelector('video')?.currentTime ?? 0) > from, soughtTo);
}

const deleteStoredFiles = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const files = await (await navigator.storage.getDirectory()).getDirectoryHandle('offline');
    for await (const name of files.keys()) await files.removeEntry(name);
  });

const entryUnder = (page: Page, group: 'Downloading' | 'Finished'): Locator =>
  page.locator('section', { has: page.getByRole('heading', { name: group, exact: true }) }).getByRole('listitem');

const isFocused = (element: Locator): Promise<boolean> => element.evaluate((node) => node === document.activeElement);

async function tabTo(control: Locator): Promise<void> {
  for (let presses = 0; presses < MOST_TABS && !(await isFocused(control)); presses++) await control.page().keyboard.press('Tab');
  expect(await isFocused(control)).toBe(true);
}

async function expectFocusRing(element: Locator): Promise<void> {
  await expect.poll(() => isFocused(element), { timeout: PAGE_MS }).toBe(true);
  expect(await element.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('solid');
}

async function expectFocusWithoutRing(element: Locator): Promise<void> {
  await expect.poll(() => isFocused(element), { timeout: PAGE_MS }).toBe(true);
  expect(await element.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('none');
}

const removeDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Remove from this phone?' });

async function askToRemoveWithKeys(page: Page): Promise<void> {
  await tabTo(page.getByRole('button', { name: `More for ${MOVIE}` }));
  await page.keyboard.press('Enter');
  await expect.poll(() => isFocused(page.getByRole('menuitem').first()), { timeout: PAGE_MS }).toBe(true);
  await page.keyboard.press('End');
  await expect.poll(() => isFocused(page.getByRole('menuitem', { name: 'Remove from this phone' })), { timeout: PAGE_MS }).toBe(true);
  await page.keyboard.press('Enter');
  await removeDialog(page).waitFor();
}

async function askToRemoveWithTaps(page: Page): Promise<void> {
  await page.getByRole('button', { name: `More for ${MOVIE}` }).tap();
  await page.getByRole('menuitem', { name: 'Remove from this phone' }).tap();
  await removeDialog(page).waitFor();
}

test('a movie is in the library, and a Viewer signs in on an Android phone', async () => {
  await connectWorker(d);
  exec('worker', ['mkdir', '-p', `/data/library/movies/${MOVIE_FOLDER}`]);
  exec('worker', ['ffmpeg', '-loglevel', 'error', '-nostdin', ...TWENTY_SECONDS_IN_TWENTY_MEGABYTES, MOVIE_PATH]);
  movie = await scannedMovie();
  await adminCalls(d).action('api/viewers:create', VIEWER);
  phone = await signedInViewer(browser, d, VIEWER, devices['Pixel 7']);
}, 300_000);

test(
  'focus stays on a movie downloaded again, also when its removal is dismissed, and goes to the head once it is removed',
  async (ctx) => {
    after(ctx, 'a movie is in the library');
    const page = await signedInViewer(browser, d, VIEWER, devices['Pixel 7']);
    await page.goto(moviePage());
    await page.getByRole('button', { name: /^Download/ }).click();
    await page.getByRole('main').getByText('On this phone', { exact: true }).waitFor();
    await deleteStoredFiles(page);

    await page.goto('/watch/downloads');
    const network = await page.context().newCDPSession(page);
    await limitDownload(network, PHONE_BYTES_PER_SECOND);
    await tabTo(page.getByRole('button', { name: `Download again: ${MOVIE}` }));
    await page.keyboard.press('Enter');
    await expectFocusRing(entryUnder(page, 'Downloading'));

    await limitDownload(network, UNLIMITED);
    await expectFocusRing(entryUnder(page, 'Finished'));

    await askToRemoveWithKeys(page);
    await page.keyboard.press('Escape');
    await expectFocusRing(entryUnder(page, 'Finished'));

    await askToRemoveWithKeys(page);
    await tabTo(page.getByRole('button', { name: 'Keep it' }));
    await page.keyboard.press('Enter');
    await expectFocusRing(entryUnder(page, 'Finished'));

    await askToRemoveWithKeys(page);
    await page.touchscreen.tap(...BESIDE_THE_DIALOG);
    await expectFocusWithoutRing(entryUnder(page, 'Finished'));

    await askToRemoveWithTaps(page);
    await page.getByRole('button', { name: 'Keep it' }).tap();
    await expectFocusWithoutRing(entryUnder(page, 'Finished'));

    await askToRemoveWithKeys(page);
    await tabTo(page.getByRole('button', { name: 'Remove', exact: true }));
    await page.keyboard.press('Enter');
    await expectFocusRing(page.getByRole('heading', { name: 'On this phone', exact: true }));
    await page.context().close();
  },
  TEST_MS,
);

test(
  "a download cut off halfway carries on by byte range and ends with the library file's bytes",
  async (ctx) => {
    after(ctx, 'a movie is in the library');
    const served = servedRanges(phone);
    const network = await phone.context().newCDPSession(phone);
    await limitDownload(network, PHONE_BYTES_PER_SECOND);
    await phone.goto(moviePage());
    await phone.getByRole('button', { name: /^Download/ }).click();
    const progress = phone.getByRole('progressbar');
    await expect.poll(async () => Number(await progress.getAttribute('aria-valuenow')), { timeout: PAGE_MS }).toBeGreaterThanOrEqual(CUT_FROM_PERCENT);

    stopStreamService();
    await phone.getByText('Waiting for a connection', { exact: true }).waitFor();
    const keptLine = await phone.getByText(/^\d+% is on this phone\. The rest follows by itself\.$/).innerText();
    const keptPercent = Number.parseInt(keptLine, 10);
    expect(keptPercent).toBeGreaterThanOrEqual(CUT_FROM_PERCENT);
    expect(keptPercent).toBeLessThan(99);
    const servedBeforeCut = served.length;

    await limitDownload(network, UNLIMITED);
    startStreamService();
    await phone.getByRole('main').getByText('On this phone', { exact: true }).waitFor({ timeout: 90_000 });
    const resumed = served[servedBeforeCut]!;
    expect(served[0]!.start).toBe(0);
    expect(Math.floor((resumed.start / resumed.totalBytes) * 100)).toBe(keptPercent);

    await playsFromPhone(phone);
    expect(await sha256OfPlayingVideo(phone)).toBe(libraryFileSha256());
  },
  TEST_MS,
);

test(
  'the finished download plays and seeks with the stream service stopped',
  async (ctx) => {
    after(ctx, 'a download cut off halfway');
    stopStreamService();
    await playsAndSeeksFromPhone(phone);
  },
  TEST_MS,
);

test(
  "the download still plays after the library's file is deleted, and removing it frees its storage",
  async (ctx) => {
    after(ctx, 'the finished download plays');
    const movieBytes = libraryFileBytes();
    exec('worker', ['rm', MOVIE_PATH]);
    await waitFor(
      'the library to mark the movie as missing its file',
      async () => {
        runInternal(d, 'library/missingFiles:scheduledCheck');
        return (await unitsOf(d, movie.workId)).find(({ unitId, state }) => unitId === movie.unitId && state === MONITORED_WITH_ITS_FILE_MISSING);
      },
      60_000,
      SECOND_MISS_CONFIRMS_AFTER_MS,
    );
    await playsAndSeeksFromPhone(phone);

    await phone.goto(moviePage());
    await phone.getByRole('main').getByText('On this phone', { exact: true }).waitFor();
    expect(await phone.getByRole('link', { name: /^(Play|Resume)/ }).count()).toBe(0);
    const usedBefore = await usedStorage(phone);
    await phone.getByRole('button', { name: 'Remove', exact: true }).click();
    await removeDialog(phone).getByRole('button', { name: 'Remove', exact: true }).click();
    await phone.getByRole('main').getByText('On this phone', { exact: true }).waitFor({ state: 'detached' });
    await expect.poll(async () => usedBefore - (await usedStorage(phone)), { timeout: PAGE_MS }).toBeGreaterThanOrEqual(movieBytes);
  },
  TEST_MS,
);
