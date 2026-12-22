import { join } from 'node:path';

import type { Markers, ScanStatus } from '@omnarr/contracts';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { DETECTION_TOLERANCE_SECONDS, expectThemeAt } from '../apps/worker/test/expectMarker.ts';
import { SEASON, type SeasonEpisode } from '../apps/worker/test/fixtures/media/season.ts';
import { after, compose, connectWorker, down, exec, rows, up, waitFor, type Deployment } from './stack.ts';
import { adminCalls, newViewer, seriesLibrary, signedInViewer, unitPage, unitsOf } from './viewer.ts';

type FileRow = { path: string; markers?: Markers };

const VIEWER = newViewer();
const RECORDED_SEASON = join(import.meta.dirname, '..', 'apps/worker/test/fixtures/media/season');
const FOLDER = 'Harbour Lights (2021)';
const SEASON_FOLDER = `/data/library/series/${FOLDER}/Season 01`;
const [FIRST] = SEASON;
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

async function importScannedSeason(): Promise<void> {
  const { query, mutation, action } = adminCalls(d);
  const { scanRunId } = await mutation<{ scanRunId: string }>('api/scan:start', { trigger: 'manual' });
  await waitFor(
    'the scan to be ready',
    async () => ((await query<ScanStatus>('api/scan:status')).run?.state === 'ready' ? true : undefined),
    IMPORTED_MS / 2,
    500,
  );
  const { libraryId, defaultReleaseProfileId } = await seriesLibrary(d);
  const imported = await action('api/scan:import', {
    scanRunId,
    folders: [{ libraryId, folder: FOLDER }],
    releaseProfileId: defaultReleaseProfileId,
    monitor: false,
  });
  expect(imported).toEqual({ imported: SEASON.length, works: 1, failed: [] });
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
    await importScannedSeason();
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

test('Skip intro shows once the opening plays, and jumps to the end of the intro marker', async (ctx) => {
  after(ctx, 'each episode gets its intro');
  const introEnds = markersOf(FIRST).intro!.endSeconds;
  const page = await signedInViewer(browser, d, VIEWER);
  await page.goto(`/watch/play/${await unitIdOf(FIRST)}?at=0`);
  const skipIntro = page.getByRole('button', { name: 'Skip intro', exact: true });
  await skipIntro.waitFor();
  const [landedAt] = await Promise.all([nextSeekLandsAt(page), skipIntro.click()]);
  expect(landedAt).toBeGreaterThanOrEqual(introEnds - SEEK_ROUNDING_SECONDS);
  expect(landedAt).toBeLessThanOrEqual(introEnds + PLAYED_ON_SECONDS);
  await skipIntro.waitFor({ state: 'detached' });
  await page.close();
}, 180_000);

test('Skip credits lands on the Next up countdown, and the episode reads watched', async (ctx) => {
  after(ctx, 'each episode gets its intro');
  const page = await signedInViewer(browser, d, VIEWER);
  const unitId = await unitIdOf(FIRST);
  await page.goto(`/watch/play/${unitId}?at=${FIRST.endingAt + DETECTION_TOLERANCE_SECONDS}`);
  await page.getByRole('button', { name: 'Skip credits', exact: true }).click();
  await page.getByText(/^Next episode in \d+$/).waitFor();
  await page.getByText('S1 · E2', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const backOnEndScreen = page.getByRole('button', { name: 'Back', exact: true }).filter({ hasText: 'Back' });
  await backOnEndScreen.click();
  await page.waitForURL((url) => url.pathname === unitPage({ workId, unitId }));
  await page.getByRole('button', { name: 'Watched', exact: true, pressed: true }).waitFor();
  await page.close();
}, 180_000);
