import type { PlaybackDraft, PlaybackProfileDetail, RungHeight } from '@omnarr/contracts';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

import { after, dataPathExists, down, exec, rows, up, waitFor, type Deployment } from './stack.ts';
import {
  adminCalls,
  isFileResponse,
  newViewer,
  pausedOnceItPlays,
  publishFirstEpisode,
  PUBLISHED_MS,
  seriesLibrary,
  servedPathOf,
  signedInViewer,
  unitPage,
  type Published,
} from './viewer.ts';

type RungVersion = { unitId: string; kind: 'rung'; height: number; fileId: string; primaryFileId: string };
type FileRow = { _id: string; path: string };
type Rung = { path: string; primaryPath: string };

const VIEWER = newViewer();
const LADDER_SEASON = '/data/ladder/series/Harbour Lights (2021) [tmdbid-900001]/Season 01';
const RUNG_MS = 300_000;
const RUNG_GONE_MS = 60_000;

let d: Deployment;
let browser: Browser;
let published: Published;
let rung: Rung;

beforeAll(async () => {
  d = await up();
  browser = await chromium.launch();
}, 600_000);
afterAll(async () => {
  await browser?.close();
  if (process.env.E2E_KEEP !== '1') await down();
});

function draftWith(profile: PlaybackProfileDetail, rungs: RungHeight[]): PlaybackDraft {
  const { keepOriginal } = profile;
  if (profile.mode === 'custom') return { mode: 'custom', target: profile.target, keepOriginal, rungs };
  return {
    mode: 'devices',
    devices: profile.devices,
    ...(profile.maxHeightOverride === undefined ? {} : { maxHeightOverride: profile.maxHeightOverride }),
    keepOriginal,
    rungs,
  };
}

async function tickRungs(rungs: RungHeight[]): Promise<void> {
  const { query, mutation } = adminCalls(d);
  const { libraryId } = await seriesLibrary(d);
  const profile = await query<PlaybackProfileDetail>('api/playback:get', { libraryId });
  await mutation('api/playback:update', { libraryId, draft: draftWith(profile, rungs) });
  expect((await query<PlaybackProfileDetail>('api/playback:get', { libraryId })).rungs).toEqual(rungs);
}

const rungVersionOf = (unitId: string) =>
  rows<RungVersion>(d.env, 'fileVersions').find((row) => row.kind === 'rung' && row.unitId === unitId && row.height === 720);

const filePath = (fileId: string): string => {
  const file = rows<FileRow>(d.env, 'files').find((row) => row._id === fileId);
  if (!file) throw new Error(`No files row ${fileId}`);
  return file.path;
};

function probedVideo(path: string): { codec_name: string; width: number; height: number } {
  const out = exec('worker', ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', path]);
  const [stream] = (JSON.parse(out) as { streams: { codec_name: string; width: number; height: number }[] }).streams;
  if (!stream) throw new Error(`No video stream in ${path}`);
  return stream;
}

async function jellyfinLibraryLocations(): Promise<string[]> {
  const [server] = rows<{ apiKey: string }>(d.env, 'jellyfinServer');
  const response = await fetch(`${d.jellyfinUrl}/Library/VirtualFolders`, { headers: { authorization: `MediaBrowser Token="${server!.apiKey}"` } });
  const folders = (await response.json()) as { Locations: string[] }[];
  return folders.flatMap((folder) => folder.Locations);
}

const qualityButton = (page: Page) => page.locator('button').filter({ hasText: /^(Auto( \(\d+p\))?|\d+p)$/ });

function partialFilePaths(page: Page): string[] {
  const served: string[] = [];
  page.on('response', (response) => {
    if (isFileResponse(response) && response.status() === 206) served.push(servedPathOf(response.url()));
  });
  return served;
}

const playingPath = async (page: Page): Promise<string> => servedPathOf(await page.locator('video').evaluate((video: HTMLVideoElement) => video.currentSrc));

test('the Admin ticks the 720p Rung and creates a Viewer', async () => {
  await tickRungs([720]);
  await adminCalls(d).action('api/viewers:create', VIEWER);
});

test(
  'S01E01 is published',
  async () => {
    published = await publishFirstEpisode(d);
  },
  PUBLISHED_MS,
);

test(
  'the 720p Rung is made from the 1080p Primary as H.264 under the ladder, outside the Jellyfin library',
  async (ctx) => {
    after(ctx, 'the Admin ticks', 'S01E01 is published');
    const version = await waitFor('the 720p Rung to be made', async () => rungVersionOf(published.unitId), RUNG_MS, 1_000);
    rung = { path: filePath(version.fileId), primaryPath: filePath(version.primaryFileId) };

    expect(rung.path.startsWith(`${LADDER_SEASON}/`)).toBe(true);
    expect(rung.path.endsWith(' - 720p.mp4')).toBe(true);
    expect(probedVideo(rung.primaryPath)).toMatchObject({ codec_name: 'h264', height: 1080 });
    expect(probedVideo(rung.path)).toEqual({ codec_name: 'h264', width: 1280, height: 720 });
    const locations = await jellyfinLibraryLocations();
    expect(locations).not.toEqual([]);
    expect(locations.filter((location) => rung.path.startsWith(`${location.replace(/\/+$/, '')}/`))).toEqual([]);
  },
  RUNG_MS + 60_000,
);

test('the Viewer sees Auto, 1080p and 720p, and picking 720p streams the Rung', async (ctx) => {
  after(ctx, 'the 720p Rung is made');
  const page = await signedInViewer(browser, d, VIEWER);
  const served = partialFilePaths(page);
  await page.goto(unitPage(published));
  await page.getByRole('link', { name: 'Play', exact: true }).click();
  await pausedOnceItPlays(page);

  await qualityButton(page).click();
  const heights = page.getByRole('menuitemcheckbox');
  expect((await heights.allInnerTexts()).map((text) => text.trim())).toEqual(['Auto', '1080p', '720p']);
  await page.getByRole('menuitemcheckbox', { name: '720p', exact: true }).click();

  await expect.poll(() => qualityButton(page).innerText()).toBe('720p');
  await expect.poll(() => playingPath(page)).toBe(rung.path);
  await expect.poll(() => served).toContain(rung.path);
  await page.close();
}, 180_000);

test(
  'unticking 720p deletes the Rung file',
  async (ctx) => {
    after(ctx, 'the 720p Rung is made');
    await tickRungs([]);
    await waitFor('the Rung file to be deleted', async () => (dataPathExists(rung.path) ? undefined : true), RUNG_GONE_MS, 1_000);
    await waitFor('the Rung version to go', async () => (rungVersionOf(published.unitId) ? undefined : true), RUNG_GONE_MS, 1_000);
  },
  RUNG_GONE_MS * 2 + 30_000,
);
