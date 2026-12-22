import { join } from 'node:path';

import type { Markers } from '@omnarr/contracts';
import { chromium, devices, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { DETECTION_TOLERANCE_SECONDS, expectThemeAt } from '../apps/worker/test/expectMarker.ts';
import { SEASON, type SeasonEpisode } from '../apps/worker/test/fixtures/media/season.ts';
import { after, compose, connectWorker, down, exec, rows, stopStreamService, up, waitFor, type Deployment } from './stack.ts';
import { adminCalls, expectVideoFromPhone, importScannedFolder, newViewer, saveShot, signedInViewer, unitPage, unitsOf } from './viewer.ts';

type FileRow = { path: string; markers?: Markers };

const VIEWER = newViewer();
const RECORDED_SEASON = join(import.meta.dirname, '..', 'apps/worker/test/fixtures/media/season');
const FOLDER = 'Harbour Lights (2021)';
const SEASON_FOLDER = `/data/library/series/${FOLDER}/Season 01`;
const [FIRST, SECOND] = SEASON;
const SEEK_ROUNDING_SECONDS = 0.1;
const PLAYED_ON_SECONDS = 2;
const IMPORTED_MS = 300_000;
const MARKED_MS = 180_000;

let d: Deployment;
let browser: Browser;
let workId: string;

beforeAll(async () => {
  d = await up();
  browser = await chromium.launch();
}, 600_000);
afterAll(async () => {
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

const libraryPath = ({ number }: SeasonEpisode) => `${SEASON_FOLDER}/Harbour Lights - S01E0${number} - Episode ${number}.mp4`;

function putInLibraryAsBrowserPlayableMp4(episode: SeasonEpisode): void {
  const recorded = `episode-${episode.number}.mkv`;
  compose(['cp', join(RECORDED_SEASON, recorded), `worker:/tmp/${recorded}`], ['test', 'worker']);
  const toAac = ['-c:v', 'copy', '-c:a', 'aac', '-ac', '2', '-movflags', '+faststart'];
  exec('worker', ['ffmpeg', '-v', 'error', '-nostdin', '-i', `/tmp/${recorded}`, ...toAac, libraryPath(episode)]);
}

const markersOf = (episode: SeasonEpisode): Markers => rows<FileRow>(d.env, 'files').find(({ path }) => path === libraryPath(episode))?.markers ?? {};

async function unitIdOf(episode: SeasonEpisode): Promise<string> {
  const unit = (await unitsOf(d, workId)).find(({ tmdbSeason, tmdbEpisode }) => tmdbSeason === 1 && tmdbEpisode === episode.number);
  if (!unit) throw new Error(`Harbour Lights has no S01E0${episode.number}`);
  return unit.unitId;
}

const nextSeekLandsAt = (page: Page) =>
  page
    .locator('video')
    .evaluate((video: HTMLVideoElement) => new Promise<number>((landed) => video.addEventListener('seeked', () => landed(video.currentTime), { once: true })));

test(
  'a season whose episodes share an opening is imported, and a Viewer is created',
  async () => {
    await connectWorker(d);
    exec('worker', ['mkdir', '-p', SEASON_FOLDER]);
    for (const episode of SEASON) putInLibraryAsBrowserPlayableMp4(episode);
    await importScannedFolder(d, 'series', FOLDER, SEASON.length);
    workId = rows<{ _id: string; title: string }>(d.env, 'works').find(({ title }) => title === 'Harbour Lights')!._id;
    await adminCalls(d).action('api/viewers:create', VIEWER);
  },
  IMPORTED_MS,
);

test(
  'each episode gets its intro and its credits where its own opening and ending play',
  async (ctx) => {
    after(ctx, 'a season whose episodes share an opening');
    await waitFor('every episode to have an intro', async () => (SEASON.every((episode) => markersOf(episode).intro) ? true : undefined), MARKED_MS);
    for (const episode of SEASON) {
      const { intro, credits } = markersOf(episode);
      expectThemeAt(intro, episode.openingAt);
      expectThemeAt(credits, episode.endingAt);
    }
  },
  MARKED_MS + 30_000,
);

const skipButton = (page: Page, name: 'Skip intro' | 'Skip credits') => page.getByRole('button', { name, exact: true });

function expectPlayedUpTo(seconds: number, reached: number): void {
  expect(reached).toBeGreaterThanOrEqual(seconds - SEEK_ROUNDING_SECONDS);
  expect(reached).toBeLessThanOrEqual(seconds + PLAYED_ON_SECONDS);
}

async function playsUntilSkipIntroShows(page: Page, episode: SeasonEpisode): Promise<void> {
  await page.goto(`/watch/play/${await unitIdOf(episode)}?at=0`);
  await skipButton(page, 'Skip intro').waitFor();
  expectPlayedUpTo(markersOf(episode).intro!.startSeconds, await page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime));
}

async function skipsToTheEndOfTheIntro(page: Page, episode: SeasonEpisode): Promise<void> {
  const [landedAt] = await Promise.all([nextSeekLandsAt(page), skipButton(page, 'Skip intro').click()]);
  expectPlayedUpTo(markersOf(episode).intro!.endSeconds, landedAt);
  await skipButton(page, 'Skip intro').waitFor({ state: 'detached' });
}

async function skipsCreditsToNextUp(page: Page, episode: SeasonEpisode): Promise<void> {
  const unitId = await unitIdOf(episode);
  await page.goto(`/watch/play/${unitId}?at=${episode.endingAt + DETECTION_TOLERANCE_SECONDS}`);
  await skipButton(page, 'Skip credits').click();
  await page.getByText(/^Next episode in \d+$/).waitFor();
  await page.getByText(`S1 · E${episode.number + 1}`, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const backOnEndScreen = page.getByRole('button', { name: 'Back', exact: true }).filter({ hasText: 'Back' });
  await backOnEndScreen.click();
  await page.waitForURL((url) => url.pathname === unitPage({ workId, unitId }));
  await page.getByRole('button', { name: 'Watched', exact: true, pressed: true }).waitFor();
}

test('Skip intro shows once the opening plays, and jumps to the end of the intro marker', async (ctx) => {
  after(ctx, 'each episode gets its intro');
  const page = await signedInViewer(browser, d, VIEWER);
  await playsUntilSkipIntroShows(page, FIRST);
  await skipsToTheEndOfTheIntro(page, FIRST);
  await page.close();
}, 180_000);

test('Skip credits lands on the Next up countdown, and the episode reads watched', async (ctx) => {
  after(ctx, 'each episode gets its intro');
  const page = await signedInViewer(browser, d, VIEWER);
  await skipsCreditsToNextUp(page, FIRST);
  await page.close();
}, 180_000);

test('an episode downloaded to a phone skips its intro and credits the same way with the stream service stopped', async (ctx) => {
  after(ctx, 'each episode gets its intro');
  const phone = await signedInViewer(browser, d, VIEWER, devices['Pixel 7']);
  await phone.goto(unitPage({ workId, unitId: await unitIdOf(SECOND) }));
  await phone.getByRole('button', { name: /^Download/ }).click();
  await phone.getByRole('main').getByText('On this phone', { exact: true }).waitFor();
  stopStreamService();

  await playsUntilSkipIntroShows(phone, SECOND);
  await expectVideoFromPhone(phone);
  await phone.touchscreen.tap(200, 200);
  await phone.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await saveShot(phone, 'skipIntro', 'phone-skip-intro.png');
  await skipsToTheEndOfTheIntro(phone, SECOND);
  await skipsCreditsToNextUp(phone, SECOND);
  await phone.close();
}, 180_000);
