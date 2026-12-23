import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ScanStatus } from '@omnarr/contracts';
import { StreamClaims } from '@omnarr/contracts/stream';
import { makeFunctionReference } from 'convex/server';
import type { Browser, BrowserContextOptions, Page, Response } from 'playwright';
import { expect } from 'vite-plus/test';

import { ADMIN, connectWorker, NEWZNAB_KEY, ports, waitFor, type Deployment } from './stack.ts';

type Args = Record<string, unknown>;
type LibraryKind = 'series' | 'movies';
type ListedLibrary = { library: { libraryId: string; defaultReleaseProfileId: string } };
type DetailUnit = { unitId: string; tmdbSeason?: number; tmdbEpisode?: number; state: string };

export type Viewer = { username: string; password: string };
export type Published = { workId: string; unitId: string };

export const PAGE_MS = 30_000;
export const PUBLISHED_MS = 1_200_000;
const SCANNED_MS = 150_000;

export const newViewer = (): Viewer => ({ username: 'e2e_viewer', password: `e2e-viewer-${randomBytes(8).toString('hex')}` });

export const adminCalls = (d: Deployment) => ({
  query: <T>(name: string, args: Args = {}): Promise<T> => d.admin.query(makeFunctionReference<'query', Args, T>(name), args),
  mutation: <T>(name: string, args: Args): Promise<T> => d.admin.mutation(makeFunctionReference<'mutation', Args, T>(name), args),
  action: <T>(name: string, args: Args): Promise<T> => d.admin.action(makeFunctionReference<'action', Args, T>(name), args),
});

const libraryOf = async (d: Deployment, kind: LibraryKind): Promise<ListedLibrary['library']> =>
  (await adminCalls(d).query<ListedLibrary>('api/library:list', { kind })).library;

export const seriesLibrary = (d: Deployment) => libraryOf(d, 'series');

export async function importScannedFolder(d: Deployment, kind: LibraryKind, folder: string, files: number): Promise<void> {
  const { query, mutation, action } = adminCalls(d);
  const { scanRunId } = await mutation<{ scanRunId: string }>('api/scan:start', { trigger: 'manual' });
  await waitFor('the scan to be ready', async () => ((await query<ScanStatus>('api/scan:status')).run?.state === 'ready' ? true : undefined), SCANNED_MS, 500);
  const { libraryId, defaultReleaseProfileId } = await libraryOf(d, kind);
  const imported = await action('api/scan:import', {
    scanRunId,
    folders: [{ libraryId, folder }],
    releaseProfileId: defaultReleaseProfileId,
    monitor: false,
  });
  expect(imported).toEqual({ imported: files, works: 1, failed: [] });
}

const HARBOUR_LIGHTS = '900001';

export async function subscribeToSeasonOne(d: Deployment, tmdbId: string): Promise<string> {
  const library = await seriesLibrary(d);
  const { workId } = await adminCalls(d).action<{ workId: string }>('api/library:subscribe', {
    tmdbId,
    kind: 'series',
    libraryId: library.libraryId,
    releaseProfileId: library.defaultReleaseProfileId,
    seasons: [1],
  });
  return workId;
}

export const unitsOf = async (d: Deployment, workId: string): Promise<DetailUnit[]> =>
  (await adminCalls(d).query<{ units: DetailUnit[] }>('api/library:detail', { workId })).units;

export async function publishFirstEpisode(d: Deployment): Promise<Published> {
  await connectWorker(d);
  await adminCalls(d).action('api/indexers:create', { name: 'Newznab Main', url: 'http://newznab:4120/api', apiKey: NEWZNAB_KEY, priority: 10 });
  const workId = await subscribeToSeasonOne(d, HARBOUR_LIGHTS);
  const unit = await waitFor(
    'S01E01 to be ready',
    async () => (await unitsOf(d, workId)).find((u) => u.tmdbSeason === 1 && u.tmdbEpisode === 1 && u.state === 'ready'),
    600_000,
    1_000,
  );
  return { workId, unitId: unit.unitId };
}

export async function signInViewer(page: Page, viewer: Viewer): Promise<void> {
  await page.goto('/login?next=/watch');
  await page.getByLabel('Username').fill(viewer.username);
  await page.getByLabel('Password', { exact: true }).fill(viewer.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/watch');
}

export async function signedInViewer(browser: Browser, d: Deployment, viewer: Viewer, device: BrowserContextOptions = {}): Promise<Page> {
  const page = await browser.newPage({ ...device, baseURL: d.webUrl });
  page.setDefaultTimeout(PAGE_MS);
  await signInViewer(page, viewer);
  return page;
}

export async function signedInAdmin(browser: Browser, d: Deployment, viewport?: { width: number; height: number }): Promise<Page> {
  const page = await browser.newPage({ baseURL: d.webUrl, ...(viewport ? { viewport } : {}) });
  page.setDefaultTimeout(PAGE_MS);
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname !== '/login');
  return page;
}

export type Outage = 'refused' | 'websocketClosed' | 'silent' | 'viewerCheckSilent';

export type BackendSwitch = { fail(outage: Outage): void; recover(): void };

export async function switchableBackend(page: Page, d: Deployment): Promise<BackendSwitch> {
  let outage: Outage | undefined;
  const backendPorts = [d.url, d.siteUrl].map((url) => new URL(url).port);
  const isBackend = (url: URL) => backendPorts.includes(url.port);

  await page.route(isBackend, async (route) => {
    if (outage === 'refused') await route.abort('connectionrefused');
    else if (outage !== 'silent') await route.continue();
  });
  await page.routeWebSocket(isBackend, (socket) => {
    if (outage === 'silent') return;
    if (outage === 'refused' || outage === 'websocketClosed') {
      void socket.close();
      return;
    }
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const asksForViewers = message.toString().includes('listViewers');
      if (outage !== 'viewerCheckSilent' || !asksForViewers) server.send(message);
    });
  });
  return { fail: (next) => void (outage = next), recover: () => void (outage = undefined) };
}

export const unitPage = ({ workId, unitId }: Published) => `/watch/${workId}/${unitId}`;

const streamOrigin = () => `http://127.0.0.1:${ports.stream}`;

const fileUrlPrefix = () => `${streamOrigin()}/v1/file/`;

export const isFileResponse = (response: Response) => response.url().startsWith(fileUrlPrefix());

export const fileTokenOf = (fileUrl: string) => fileUrl.slice(fileUrlPrefix().length).split('?')[0]!;

function tokenParts(token: string): { payload: string; signature: string } {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) throw new Error(`Not a signed stream token: ${token}`);
  return { payload, signature };
}

export const claimsOf = (token: string): StreamClaims => StreamClaims.parse(JSON.parse(Buffer.from(tokenParts(token).payload, 'base64url').toString('utf8')));

export const servedPathOf = (fileUrl: string): string => claimsOf(fileTokenOf(fileUrl)).path;

export const pausedOnceItPlays = (page: Page) =>
  page.waitForFunction(() => {
    const video = document.querySelector('video');
    if (video === null || video.paused || video.currentTime === 0) return false;
    video.pause();
    return true;
  });

export async function expectVideoFromPhone(page: Page): Promise<void> {
  expect(await page.locator('video').evaluate((video: HTMLVideoElement) => new URL(video.currentSrc).protocol)).toBe('blob:');
}

const ARTIFACTS_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'artifacts');

export async function saveShot(page: Page, scenario: string, name: string): Promise<void> {
  const dir = join(ARTIFACTS_ROOT, scenario);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name), animations: 'disabled' });
}

export async function readDeviceCode(page: Page): Promise<string> {
  await page.getByRole('heading', { name: 'Sign in with your phone', exact: true }).waitFor();
  return waitFor(
    'a formatted TV device code',
    async () => {
      const text = (await page.locator('[data-tv-code-value]').textContent())?.trim() ?? '';
      return /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(text) ? text : undefined;
    },
    PAGE_MS,
    200,
  );
}

export async function approveOnPhone(
  browser: Browser,
  d: Deployment,
  viewer: Viewer,
  code: string,
  options: { deviceName?: string; screenshot?: { scenario: string; name: string } } = {},
): Promise<void> {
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
  if (options.screenshot) await saveShot(phone, options.screenshot.scenario, options.screenshot.name);
  await phone.close();
}
