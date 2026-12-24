import type { CreateViewerResult, LibraryList, OfflineWatchEntry, ScanImportResponse, ScanRunState, ScanStatus, UnitState } from '@omnarr/contracts';
import { chromium, devices, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vite-plus/test';

import { promotedWebRelease, rebuiltWebRelease, type Release } from './releases.ts';
import {
  after,
  compose,
  connectWorker,
  down,
  exec,
  finishSetup,
  runInternal,
  startStreamService,
  stopStreamService,
  up,
  useRelease,
  waitFor,
  type Deployment,
} from './stack.ts';
import {
  adminCalls,
  expectVideoFromPhone,
  isFileResponse,
  newViewer,
  PAGE_MS,
  pausedOnceItPlays,
  type Published,
  saveShot,
  signedInViewer,
  signInViewer,
  unitsOf,
  type Viewer,
} from './viewer.ts';

const VIEWER = newViewer();
const VIEWER_TO_DELETE: Viewer = { ...newViewer(), username: 'e2e_deleted' };
const MOVIE = 'The Quiet Orchard';
const MOVIE_FOLDER = `${MOVIE} (2020)`;
const MOVIE_PATH = `/data/library/movies/${MOVIE_FOLDER}/${MOVIE_FOLDER}.mp4`;
const LINE_AFTER_TEN_SECONDS = 'The orchard is quiet tonight.';
const SUBTITLES = `1\n00:00:10,000 --> 00:00:20,000\n${LINE_AFTER_TEN_SECONDS}\n`;
const TWENTY_SECONDS_IN_TWENTY_MEGABYTES = [
  '-f lavfi -i testsrc2=size=1280x720:rate=24:duration=20',
  '-f lavfi -i sine=frequency=440:sample_rate=48000:duration=20',
  '-f srt -i pipe:0',
  '-c:v libx264 -preset ultrafast -pix_fmt yuv420p -b:v 8M -minrate 8M -maxrate 8M -bufsize 8M -x264-params nal-hrd=cbr',
  '-c:a aac -ac 2 -metadata:s:a:0 language=eng -c:s mov_text -metadata:s:s:0 language=eng -movflags +faststart',
].flatMap((group) => group.split(' '));
const PHONE_BYTES_PER_SECOND = 2_000_000;
const UNLIMITED = -1;
const CUT_FROM_PERCENT = 40;
const NOTICES_CUT_MS = 60_000;
const SECOND_MISS_CONFIRMS_AFTER_MS = 1_000;
const MOST_TABS = 20;
const BESIDE_THE_DIALOG = [200, 20] as const;
const REACHES_SERVER_MS = 60_000;
const TEST_MS = 180_000;
const WEB_BUILD_MS = 600_000;
const ENDED_SCAN_STATES: ScanRunState[] = ['ready', 'failed', 'cancelled'];
const PLAYABLE_WITH_SUBTITLES_INSIDE: UnitState = 'notInTargetFormat';
const MONITORED_WITH_ITS_FILE_MISSING: UnitState = 'failed';

let d: Deployment;
let browser: Browser;
let phone: Page;
let travellingPhone: BrowserContext;
let openedOffline: Page;
let secondSession: Page;
let movie: Published;

beforeAll(async () => {
  d = await up({ limits: { fileMissingConfirmMs: SECOND_MISS_CONFIRMS_AFTER_MS } });
  browser = await chromium.launch();
}, 600_000);
afterAll(async () => {
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

async function saveOpenPages(testName: string): Promise<void> {
  const failedTest = testName.replaceAll(/[^a-z0-9]+/gi, '-').slice(0, 60);
  const openPages = browser.contexts().flatMap((device) => device.pages());
  await Promise.all(
    openPages.map((page, index) =>
      saveShot(page, 'offline', `failed-${failedTest}-${index + 1}.png`).catch((error: unknown) => console.log(`e2e: no screenshot of ${page.url()}`, error)),
    ),
  );
}

beforeEach(({ onTestFailed, task }) => {
  onTestFailed(() => saveOpenPages(task.name));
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
  const unit = await waitFor(
    'the movie to be playable',
    async () => (await unitsOf(d, work.workId)).find(({ state }) => state === PLAYABLE_WITH_SUBTITLES_INSIDE),
    60_000,
    500,
  );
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

async function seeksTenSecondsAndPlaysOn(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Forward 10 seconds' }).click();
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video !== null && video.currentTime >= 10 && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  });
  const soughtTo = await page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction((from) => (document.querySelector('video')?.currentTime ?? 0) > from, soughtTo);
}

async function playsAndSeeksFromPhone(page: Page): Promise<void> {
  await playsFromPhone(page);
  await seeksTenSecondsAndPlaysOn(page);
}

async function turnOnEnglishSubtitles(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Audio and subtitles' }).click();
  const menu = page.getByRole('menu', { name: 'Audio and subtitles' });
  await menu.getByRole('group', { name: 'Subtitles' }).getByRole('menuitemradio', { name: 'English' }).click();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
}

async function coldStart(device: BrowserContext): Promise<Page> {
  await Promise.all(device.pages().map((page) => page.close()));
  const page = await device.newPage();
  await page.goto('/');
  return page;
}

const untilOmnarrIsKept = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

async function downloadMovie(page: Page): Promise<void> {
  await page.goto(moviePage());
  await page.getByRole('button', { name: /^Download/ }).click();
  await page.getByRole('main').getByText('On this phone', { exact: true }).waitFor();
}

async function phoneWithMovie(viewer: Viewer): Promise<BrowserContext> {
  const device = await browser.newContext({ ...devices['Pixel 7'], baseURL: d.webUrl });
  device.setDefaultTimeout(PAGE_MS);
  const page = await device.newPage();
  await signInViewer(page, viewer);
  await downloadMovie(page);
  await untilOmnarrIsKept(page);
  return device;
}

const hasNewerBuildWaiting = (page: Page): Promise<boolean> => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting !== null);

const isDroppingOmnarr = (page: Page): Promise<boolean> =>
  page.evaluate(async () => {
    const kept = await navigator.serviceWorker.getRegistration();
    return kept === undefined || kept.waiting !== null;
  });

const buildOf = (page: Page): Promise<string> => page.evaluate<string>('window.__NUXT__.config.app.buildId');

const keptOnPhone = (page: Page): Promise<{ workers: number; apps: number }> =>
  page.evaluate(async () => ({
    workers: (await navigator.serviceWorker.getRegistrations()).length,
    apps: (await caches.keys()).filter((name) => name.startsWith('omnarr-app-')).length,
  }));

async function serveWeb(release: Release): Promise<void> {
  useRelease(release);
  compose(['up', '-d', '--wait', '--no-deps', 'web']);
  await waitFor(`the web app ${release.version} to be served`, async () => (await fetch(d.webUrl)).ok || undefined, PAGE_MS, 500);
}

const loadedAt = (page: Page): Promise<number> => page.evaluate(() => performance.timeOrigin);

const deleteStoredFiles = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const files = await (await navigator.storage.getDirectory()).getDirectoryHandle('offline');
    for await (const name of files.keys()) await files.removeEntry(name);
  });

const storedFiles = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const files = await (await navigator.storage.getDirectory()).getDirectoryHandle('offline');
    return Array.fromAsync(files.keys());
  });

type StoredRows = { downloads: unknown; extras: unknown; waitingWatch: { entries: OfflineWatchEntry[] } };

const storedRows = <Store extends keyof StoredRows>(page: Page, store: Store): Promise<StoredRows[Store][]> =>
  page.evaluate(async (name) => {
    const answerOf = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const database = await answerOf(indexedDB.open('omnarr-offline'));
    try {
      return await answerOf<StoredRows[Store][]>(database.transaction(name).objectStore(name).getAll());
    } finally {
      database.close();
    }
  }, store);

const copiesOnPhone = async (page: Page) => ({
  files: await storedFiles(page),
  downloads: await storedRows(page, 'downloads'),
  extras: await storedRows(page, 'extras'),
});

async function positionsNotSent(page: Page): Promise<number[]> {
  const waiting = await storedRows(page, 'waitingWatch');
  return waiting.flatMap(({ entries }) => entries.flatMap((entry) => ('seconds' in entry ? [entry.seconds] : [])));
}

const entryUnder = (page: Page, group: 'Downloading' | 'Finished'): Locator =>
  page.locator('section', { has: page.getByRole('heading', { name: group, exact: true }) }).getByRole('listitem');

const finishedMovie = (page: Page): Locator => entryUnder(page, 'Finished').getByRole('link', { name: `Play ${MOVIE}` });

const resumeLink = (page: Page, clock: string): Locator => page.getByRole('link', { name: `Resume from ${clock}`, exact: true });

async function stopsAt(page: Page, seconds: number): Promise<void> {
  await pausedOnceItPlays(page);
  await page.locator('video').evaluate((video: HTMLVideoElement, at) => {
    video.currentTime = at;
  }, seconds);
}

async function watchedOfflineThenReopened(device: BrowserContext, seconds: number): Promise<Page> {
  await device.setOffline(true);
  const watching = await coldStart(device);
  await finishedMovie(watching).click();
  await stopsAt(watching, seconds);
  await expect.poll(() => positionsNotSent(watching), { timeout: PAGE_MS }).toEqual([seconds]);
  const reopened = await coldStart(device);
  await finishedMovie(reopened).waitFor();
  return reopened;
}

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
  const makeMovie = ['ffmpeg', '-loglevel', 'error', '-nostdin', ...TWENTY_SECONDS_IN_TWENTY_MEGABYTES, MOVIE_PATH];
  compose(['exec', '-T', 'worker', ...makeMovie], ['test', 'worker'], SUBTITLES);
  movie = await scannedMovie();
  await adminCalls(d).action('api/viewers:create', VIEWER);
  phone = await signedInViewer(browser, d, VIEWER, devices['Pixel 7']);
}, 300_000);

test(
  'focus stays on a movie downloaded again, also when its removal is dismissed, and goes to the head once it is removed',
  async (ctx) => {
    after(ctx, 'a movie is in the library');
    const page = await signedInViewer(browser, d, VIEWER, devices['Pixel 7']);
    await downloadMovie(page);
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
  'without a network, omnarr opens to the downloads, and one plays, seeks and shows its subtitles',
  async (ctx) => {
    after(ctx, 'a movie is in the library');
    travellingPhone = await phoneWithMovie(VIEWER);
    await travellingPhone.setOffline(true);
    openedOffline = await coldStart(travellingPhone);
    await openedOffline.waitForURL((url) => url.pathname === '/watch/downloads');
    await finishedMovie(openedOffline).click();
    await pausedOnceItPlays(openedOffline);
    await expectVideoFromPhone(openedOffline);
    await turnOnEnglishSubtitles(openedOffline);
    await seeksTenSecondsAndPlaysOn(openedOffline);
    await openedOffline.getByText(LINE_AFTER_TEN_SECONDS, { exact: true }).waitFor();
  },
  TEST_MS,
);

test(
  'back online, the page opened without a network browses the library and is not loaded again',
  async (ctx) => {
    after(ctx, 'without a network, omnarr opens');
    const openedAt = await loadedAt(openedOffline);
    await travellingPhone.setOffline(false);
    await openedOffline.goBack();
    await openedOffline.getByRole('link', { name: 'Library', exact: true }).click();
    await openedOffline.getByRole('main').getByRole('link', { name: MOVIE }).click();
    await openedOffline.getByRole('heading', { name: MOVIE, exact: true }).waitFor();
    expect(new URL(openedOffline.url()).pathname).toBe(moviePage());
    expect(await loadedAt(openedOffline)).toBe(openedAt);
  },
  TEST_MS,
);

test(
  'a position watched offline survives closing omnarr and reaches a second session once the phone is back online',
  async (ctx) => {
    after(ctx, 'without a network, omnarr opens');
    await watchedOfflineThenReopened(travellingPhone, 8.5);
    secondSession = await signedInViewer(browser, d, VIEWER);
    await secondSession.goto(moviePage());

    await travellingPhone.setOffline(false);
    await resumeLink(secondSession, '0:08').waitFor({ timeout: REACHES_SERVER_MS });
  },
  TEST_MS,
);

test(
  'a newer position from the second session is kept when the phone is back online',
  async (ctx) => {
    after(ctx, 'a position watched offline');
    const reopened = await watchedOfflineThenReopened(travellingPhone, 5.5);
    await secondSession.getByRole('link', { name: 'Start over', exact: true }).click();
    await stopsAt(secondSession, 12.5);
    await secondSession.goBack();
    await resumeLink(secondSession, '0:12').waitFor();

    await travellingPhone.setOffline(false);
    await expect.poll(() => positionsNotSent(reopened), { timeout: REACHES_SERVER_MS }).toEqual([]);
    await secondSession.goto(moviePage());
    await resumeLink(secondSession, '0:12').waitFor();
    await secondSession.context().close();
  },
  TEST_MS,
);

test(
  'a Viewer the Admin deleted has no copy left on the phone once it is back online',
  async (ctx) => {
    after(ctx, 'a movie is in the library');
    await finishSetup(d);
    const { action, mutation } = adminCalls(d);
    const created = await action<CreateViewerResult>('api/viewers:create', VIEWER_TO_DELETE);
    if ('error' in created) throw new Error(`The Viewer was not created: ${created.error}`);
    const device = await phoneWithMovie(VIEWER_TO_DELETE);
    await device.setOffline(true);
    const page = await coldStart(device);
    await expect
      .poll(() => copiesOnPhone(page), { timeout: PAGE_MS })
      .toEqual({ files: [expect.any(String)], downloads: [expect.anything()], extras: [expect.anything()] });

    expect(await mutation('api/viewers:remove', { id: created.viewer.id })).toEqual({ ok: true });
    await device.setOffline(false);
    await expect.poll(() => copiesOnPhone(page), { timeout: REACHES_SERVER_MS }).toEqual({ files: [], downloads: [], extras: [] });
    await device.close();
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
    const progress = phone.getByRole('progressbar', { name: 'Downloading', exact: true });
    await expect.poll(async () => Number(await progress.getAttribute('aria-valuenow')), { timeout: PAGE_MS }).toBeGreaterThanOrEqual(CUT_FROM_PERCENT);

    await phone.context().setOffline(true);
    stopStreamService();
    await phone.context().setOffline(false);
    await phone.getByText('Waiting for a connection', { exact: true }).waitFor({ timeout: NOTICES_CUT_MS });
    const keptLine = await phone.getByText(/^\d+% is on this phone\. The rest follows by itself\.$/).innerText();
    const keptPercent = Number.parseInt(keptLine, 10);
    expect(keptPercent).toBeGreaterThanOrEqual(CUT_FROM_PERCENT);
    expect(keptPercent).toBeLessThan(99);
    const servedBeforeCut = served.length;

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

test(
  'a changed web build reaches the phone once it is back online, and opens without a network with the download still there',
  async (ctx) => {
    after(ctx, 'without a network, omnarr opens');
    await travellingPhone.setOffline(true);
    await serveWeb(rebuiltWebRelease());

    const page = await coldStart(travellingPhone);
    await page.waitForURL((url) => url.pathname === '/watch/downloads');
    const buildBefore = await buildOf(page);
    await travellingPhone.setOffline(false);
    await expect.poll(() => hasNewerBuildWaiting(page), { timeout: PAGE_MS }).toBe(true);

    await travellingPhone.setOffline(true);
    const updated = await waitFor(
      'the changed web build to open',
      async () => {
        const reopened = await coldStart(travellingPhone);
        return (await buildOf(reopened)) === buildBefore ? undefined : reopened;
      },
      PAGE_MS,
    );
    await finishedMovie(updated).waitFor();
  },
  WEB_BUILD_MS,
);

test(
  'after a sign-out, omnarr opens to the sign-in page without a network',
  async (ctx) => {
    after(ctx, 'without a network, omnarr opens');
    await travellingPhone.setOffline(false);
    const signedIn = await coldStart(travellingPhone);
    await signedIn.getByRole('button', { name: `User menu: ${VIEWER.username}` }).click();
    await signedIn.getByRole('menuitem', { name: 'Sign out' }).click();
    await signedIn.waitForURL((url) => url.pathname === '/login');

    await travellingPhone.setOffline(true);
    const signedOut = await coldStart(travellingPhone);
    await signedOut.getByRole('heading', { name: 'Sign in to omnarr' }).waitFor();
    expect(new URL(signedOut.url()).pathname).toBe('/login');
  },
  TEST_MS,
);

test(
  'once the same web image is started as a release, the phone that kept omnarr drops it',
  async (ctx) => {
    after(ctx, 'without a network, omnarr opens');
    await travellingPhone.setOffline(false);
    const kept = await keptOnPhone(await coldStart(travellingPhone));
    expect(kept.workers).toBe(1);
    expect(kept.apps).toBeGreaterThan(0);

    await serveWeb(promotedWebRelease());
    const released = await coldStart(travellingPhone);
    await expect.poll(() => isDroppingOmnarr(released), { timeout: PAGE_MS }).toBe(true);
    await waitFor(
      'the phone to drop omnarr',
      async () => {
        const { workers, apps } = await keptOnPhone(await coldStart(travellingPhone));
        return workers + apps === 0 || undefined;
      },
      PAGE_MS,
    );
  },
  TEST_MS,
);
