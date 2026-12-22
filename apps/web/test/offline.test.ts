import { type Markers, noPreferences, type OfflineLinks, type OfflineSource } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { ref } from 'vue';

import { browserSupport } from '../lib/offline/browser';
import { offlineDownloads, type OfflineDownloads } from '../lib/offline/downloads';
import { storesVideos } from '../lib/offline/files';
import { offerOf, offlineSource } from '../lib/offline/pick';
import { fileNameOf, isComplete, type OfflineRecord, type OfflineTitle } from '../lib/offline/record';
import { type OfflineSupport, supportFrom } from '../lib/offline/support';
import { RANGE_BYTES, transfer } from '../lib/offline/transfer';
import { reached } from '../lib/reached';
import { deviceOf, h264, MIB, Phone, PrivateFolder, sameBytes, Server, title, unitId, videoBytes } from './offlineFakes';

const ANA = 'ana';
const BEN = 'ben';
const PILOT = unitId('pilot');
const VIDEO = videoBytes(19 * MIB + 5, 7);
const NEWER = videoBytes(17 * MIB + 3, 11);

let phone: Phone;
let server: Server;
const opened = new Set<OfflineDownloads>();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  phone = new Phone();
  server = new Server();
  server.videos = [{ fileId: 'first', bytes: VIDEO }];
  vi.stubGlobal('fetch', server.fetch);
});

afterEach(() => {
  closeOmnarr();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function openOmnarr(viewerId = ANA) {
  const { device, comesOnline } = deviceOf(phone, server);
  const offline = offlineDownloads(viewerId, device);
  opened.add(offline);
  return { offline, comesOnline };
}

function closeOmnarr() {
  for (const offline of opened) offline.stop();
  opened.clear();
}

const statusOf = (offline: OfflineDownloads, unit = PILOT) => offline.downloads.value.find((download) => download.title.unitId === unit)?.status;

const TICK_MS = 100;
const GIVE_UP_AFTER_TICKS = 3000;

async function until(assertion: () => void): Promise<void> {
  for (let tick = 0; tick < GIVE_UP_AFTER_TICKS; tick++) {
    try {
      return assertion();
    } catch {
      await vi.advanceTimersByTimeAsync(TICK_MS);
      await new Promise((turned) => setImmediate(turned));
    }
  }
  assertion();
}

const reaches = (offline: OfflineDownloads, status: object, unit = PILOT) => until(() => expect(statusOf(offline, unit)).toMatchObject(status));

const storedVideo = () => {
  const [record] = phone.records.values();
  return record && phone.video(fileNameOf(record));
};

const videoRanges = () => server.requests.flatMap(({ url, range }) => (url.includes('/video/') && range ? [range] : []));

async function cutOffAt(bytes: number) {
  server.cutsAfterBytes = bytes;
  const { offline, comesOnline } = openOmnarr();
  await offline.start(title('pilot'));
  await reaches(offline, { name: 'noConnection' });
  return { offline, comesOnline };
}

describe('which file is downloaded', () => {
  const source = (heightClass: number, codec = 'h264'): OfflineSource => ({
    fileId: String(heightClass),
    url: '/file',
    format: { ...h264(heightClass), video: { codec, bitDepth: 8, hdr: 'sdr' } },
    sizeBytes: heightClass * MIB,
    audio: [],
  });
  const picked = (...sources: OfflineSource[]) => offlineSource(sources, (format) => format?.video.codec === 'h264')?.format.heightClass;

  test('the tallest up to 720p this phone plays, else the lowest above it, else none', () => {
    expect(picked(source(2160), source(1080), source(720), source(480))).toBe(720);
    expect(picked(source(1080), source(480), source(720, 'hevc'))).toBe(480);
    expect(picked(source(2160), source(1080))).toBe(1080);
    expect(picked(source(1080, 'hevc'))).toBeUndefined();
  });

  test('a title with no file this phone plays is refused with the reason, and nothing is stored', async () => {
    const { device } = deviceOf(phone, server);
    const offline = offlineDownloads(ANA, { ...device, decodes: () => false });
    opened.add(offline);
    expect(await offline.start(title('pilot'))).toEqual({ refused: 'cantPlay' });
    expect(phone.records.size).toBe(0);
  });

  test('the offer names the audio only when the copy starts in another language than the Player would', () => {
    const track = (language: 'ja' | 'en', inPlainFile: boolean) => ({ language, channels: 2, default: inPlainFile, inPlainFile });
    const file = { ...source(1080), format: h264(1080), audio: [track('ja', true), track('en', false)] };
    const links: OfflineLinks = {
      sources: [file],
      subtitles: [],
      durationSeconds: 1,
      markers: {},
      preferences: { ...noPreferences(), audioLanguages: ['en'] },
    };
    expect(offerOf(links, file, false)).toEqual({ heightClass: 1080, sizeBytes: 1080 * MIB, otherAudio: 'ja' });
    expect(offerOf(links, file, true)).not.toHaveProperty('otherAudio');
    expect(offerOf({ ...links, preferences: noPreferences() }, file, false)).not.toHaveProperty('otherAudio');
  });
});

describe('a cut-off download', () => {
  test('carries on from its last stored byte after a reload and an expired link', async () => {
    const cut = 10 * MIB;
    await cutOffAt(cut);
    closeOmnarr();
    server.expireLinks();
    server.cutsAfterBytes = Infinity;
    server.requests.length = 0;

    const { offline } = openOmnarr();
    await reaches(offline, { name: 'finished' });
    expect(videoRanges()[0]).toBe(`bytes=${cut}-${cut + RANGE_BYTES - 1}`);
    expect(sameBytes(storedVideo(), VIDEO)).toBe(true);
    expect(offline.downloads.value[0]?.startedOver).toBe(false);
  });

  test('gets a new link when its own expires on the way', async () => {
    const { offline, comesOnline } = await cutOffAt(10 * MIB);
    server.cutsAfterBytes = Infinity;
    const asked = server.linksAsked;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (server.linksAsked === asked + 1) server.expireLinks();
      return server.fetch(url, init);
    });
    comesOnline();
    await reaches(offline, { name: 'finished' });
    expect(server.linksAsked).toBeGreaterThan(asked + 1);
    expect(sameBytes(storedVideo(), VIDEO)).toBe(true);
  });

  test('carries on at once when the connection returns', async () => {
    const { offline, comesOnline } = await cutOffAt(4 * MIB);
    server.cutsAfterBytes = Infinity;
    comesOnline();
    await reaches(offline, { name: 'finished' });
    expect(sameBytes(storedVideo(), VIDEO)).toBe(true);
  });

  test('lets the screen sleep until bytes move again', async () => {
    const { offline, comesOnline } = await cutOffAt(4 * MIB);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(phone.screenIsKeptOn).toBe(false);
    server.cutsAfterBytes = Infinity;
    server.stallsAfterBytes = 12 * MIB;
    comesOnline();
    await reaches(offline, { name: 'downloading' });
    expect(phone.screenIsKeptOn).toBe(true);
  });

  test('stays without a connection while only the picture arrives and the video does not', async () => {
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    server.reachable = false;
    await reaches(offline, { name: 'noConnection' });
    expect(phone.extras.size).toBe(0);
    server.streamAnswers = false;
    server.comesBack();
    await until(() => expect(phone.extras.size).toBe(1));
    for (let tick = 0; tick < 20; tick++) {
      await vi.advanceTimersByTimeAsync(TICK_MS);
      expect([statusOf(offline)?.name, phone.screenIsKeptOn]).toEqual(['noConnection', false]);
    }
  });

  test('has one request for links outstanding,however long the server is out of reach', async () => {
    const { offline } = await cutOffAt(10 * MIB);
    server.reachable = false;
    const asked = server.linksAsked;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(server.linksAsked).toBe(asked + 1);
    server.cutsAfterBytes = Infinity;
    server.comesBack();
    await reaches(offline, { name: 'finished' });
    expect(sameBytes(storedVideo(), VIDEO)).toBe(true);
  });

  test.each([
    ['the server has a new file for the title', { fileId: 'second', bytes: NEWER }],
    ['another file took its place on disk', { fileId: 'first', bytes: NEWER }],
  ])('starts over and says so when %s', async (_case, replacement) => {
    const { offline, comesOnline } = await cutOffAt(10 * MIB);
    server.videos = [replacement];
    server.cutsAfterBytes = Infinity;
    comesOnline();
    await reaches(offline, { name: 'finished' });
    expect(sameBytes(storedVideo(), NEWER)).toBe(true);
    expect(phone.videos.size).toBe(1);
    expect(offline.downloads.value[0]?.startedOver).toBe(true);
  });

  test('stops and leaves nothing stored when the title left the server', async () => {
    const { offline, comesOnline } = await cutOffAt(10 * MIB);
    server.linksRefused = { error: 'notPlayable' };
    comesOnline();
    await reaches(offline, { name: 'stopped', reason: 'gone' });
    expect(phone.videos.size).toBe(0);
  });

  test('stops after a few failed tries, keeps its bytes, and carries on from them when asked', async () => {
    const { offline, comesOnline } = await cutOffAt(10 * MIB);
    server.cutsAfterBytes = Infinity;
    server.videoStatus = 404;
    comesOnline();
    await reaches(offline, { name: 'stopped', reason: 'failed' });
    server.videoStatus = undefined;
    server.requests.length = 0;
    await offline.retry(PILOT);
    await reaches(offline, { name: 'finished' });
    expect(videoRanges()[0]).toMatch(`bytes=${10 * MIB}-`);
    expect(sameBytes(storedVideo(), VIDEO)).toBe(true);
  });

  test('tried again after the next one is done counts as the later to finish', async () => {
    server.videoStatus = 404;
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    await reaches(offline, { name: 'stopped', reason: 'failed' });
    server.videoStatus = undefined;
    const second = unitId('second');
    await offline.start(title('second'));
    await reaches(offline, { name: 'finished' }, second);
    await offline.retry(PILOT);
    await reaches(offline, { name: 'finished' });
    const finishedAt = (unit = PILOT) => offline.downloads.value.find((download) => download.title.unitId === unit)!.finishedAt;
    await until(() => expect(finishedAt()).toBeGreaterThan(finishedAt(second)));
  });
});

describe('a subtitle the server takes minutes to convert', () => {
  const CONVERTS_FOR_MS = 240_000;

  async function videoStoredBeforeItsSubtitle() {
    server.subtitles = ['English'];
    server.subtitlesReadyAt = Date.now() + CONVERTS_FOR_MS;
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    await until(() => expect(offline.downloads.value[0]?.storedBytes).toBe(VIDEO.length));
    expect(Date.now()).toBeLessThan(server.subtitlesReadyAt);
    return offline;
  }

  test('neither holds up the video nor reads as a lost connection, and is stored in the end', async () => {
    const offline = await videoStoredBeforeItsSubtitle();
    while (Date.now() < server.subtitlesReadyAt - TICK_MS) {
      expect(statusOf(offline)).toEqual({ name: 'downloading' });
      await vi.advanceTimersByTimeAsync(TICK_MS);
    }
    await reaches(offline, { name: 'finished' });
    expect((await offline.open(PILOT))?.subtitles).toHaveLength(1);
  });

  test('reads as downloading again once the server is back', async () => {
    const offline = await videoStoredBeforeItsSubtitle();
    server.reachable = false;
    await reaches(offline, { name: 'noConnection' });
    server.comesBack();
    await reaches(offline, { name: 'downloading' });
    expect(Date.now()).toBeLessThan(server.subtitlesReadyAt);
  });
});

describe('a phone killed at any moment', () => {
  async function killedAt(step: number): Promise<boolean> {
    phone = new Phone();
    phone.diesAtStep = step;
    const { offline } = openOmnarr();
    await offline.start(title('pilot')).catch(() => undefined);
    await until(() => expect(phone.isOff || statusOf(offline)?.name === 'finished').toBe(true));
    closeOmnarr();
    return phone.isOff;
  }

  test('never yields a finished file with missing bytes, also while space is reserved', async () => {
    let step = 1;
    while (await killedAt(step)) {
      for (const record of phone.records.values()) expect(isComplete(record), `killed at step ${step}`).toBe(record.finishedAt !== undefined);
      phone.restart();
      const { offline } = openOmnarr();
      await offline.start(title('pilot'));
      await reaches(offline, { name: 'finished' });
      expect(sameBytes(storedVideo(), VIDEO), `killed at step ${step}`).toBe(true);
      closeOmnarr();
      step += 1;
    }
    expect(step).toBeGreaterThan(10);
  });
});

describe('not enough space', () => {
  test('known before it starts: nothing is fetched and no file is left', async () => {
    phone.quotaBytes = 5 * MIB;
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    await reaches(offline, { name: 'stopped', reason: 'noSpaceToStart' });
    expect(videoRanges()).toEqual([]);
    expect(phone.videos.size).toBe(0);
  });

  test('met halfway: the partial file goes, and trying again with space finishes it', async () => {
    phone.diskBytes = 12 * MIB;
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    await reaches(offline, { name: 'stopped', reason: 'ranOutOfSpace' });
    expect(phone.videos.size).toBe(0);
    expect(offline.usage.value).toEqual({ ownBytes: 0, othersBytes: 0 });
    phone.diskBytes = Infinity;
    await offline.retry(PILOT);
    await reaches(offline, { name: 'finished' });
    expect(sameBytes(storedVideo(), VIDEO)).toBe(true);
  });
});

test('no space for the subtitles stops the video while it is still arriving', async () => {
  server.subtitles = ['English'];
  server.stallsAfterBytes = 10 * MIB;
  phone.storesExtras = false;
  const { offline } = openOmnarr();
  await offline.start(title('pilot'));
  await reaches(offline, { name: 'stopped', reason: 'ranOutOfSpace' });
  expect(phone.videos.size).toBe(0);
});

describe('cancel and remove', () => {
  const nothingLeft = () => until(() => expect([phone.records.size, phone.extras.size, phone.videos.size]).toEqual([0, 0, 0]));

  test('a download leaves nothing while a part of it is being written', async () => {
    server.subtitles = ['English'];
    server.stallsAfterBytes = 10 * MIB;
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    await until(() => expect([storedVideo()?.length, phone.extras.size]).toEqual([10 * MIB, 1]));
    expect(phone.openVideos.size).toBe(1);
    await offline.remove(PILOT);
    await nothingLeft();
    expect(phone.openVideos.size).toBe(0);
  });

  test('a cut-off download leaves nothing, and the next one starts', async () => {
    const { offline } = await cutOffAt(10 * MIB);
    await offline.start(title('second'));
    expect(statusOf(offline)?.name).toBe('noConnection');
    server.cutsAfterBytes = Infinity;
    await offline.remove(PILOT);
    await reaches(offline, { name: 'finished' }, unitId('second'));
    await offline.remove(unitId('second'));
    await nothingLeft();
  });

  test('a finished download leaves nothing', async () => {
    server.subtitles = ['English'];
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    await reaches(offline, { name: 'finished' });
    await offline.remove(PILOT);
    await nothingLeft();
    expect(offline.downloads.value).toEqual([]);
  });
});

describe('a finished download', () => {
  async function finished(viewerId = ANA) {
    server.subtitles = ['English', 'German'];
    const { offline } = openOmnarr(viewerId);
    await offline.start(title('pilot'));
    await reaches(offline, { name: 'finished' });
    return offline;
  }

  test('is there after a reload with its title, still, duration and subtitles, and asks the server for nothing', async () => {
    await finished();
    closeOmnarr();
    server.requests.length = 0;
    server.linksAsked = 0;
    server.reachable = false;

    const { offline } = openOmnarr();
    await reaches(offline, { name: 'finished' });
    const [download] = offline.downloads.value;
    expect(download).toMatchObject({ title: { title: 'The Long Night', work: { title: 'Harbour' } }, durationSeconds: 2700, heightClass: 720 });
    expect(download?.imageUrl).toMatch(/^blob:/);
    const playback = await offline.open(PILOT);
    expect(playback?.source).toMatchObject({ fileId: 'first', url: expect.stringMatching(/^blob:/) });
    expect(playback?.subtitles).toEqual([
      expect.objectContaining({ label: 'English', url: expect.stringMatching(/^blob:/) }),
      expect.objectContaining({ label: 'German' }),
    ]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(server.requests).toEqual([]);
    expect(server.linksAsked).toBe(0);
  });

  test('is in the list from the moment the phone was read, and not missing before', async () => {
    await finished();
    closeOmnarr();
    const { offline } = openOmnarr();
    expect([offline.isRead.value, offline.downloads.value.length]).toEqual([false, 0]);
    await reached(offline.isRead, (isRead): isRead is true => isRead);
    expect(offline.downloads.value).toHaveLength(1);
  });

  test("of a movie keeps the movie's backdrop, and its poster only without one", async () => {
    const posterUrl = 'http://images/poster';
    const movie = (id: string, backdropUrl?: string): OfflineTitle => ({
      ...title(id),
      kind: 'movie',
      stillUrl: undefined,
      work: { ...title(id).work, kind: 'movie', posterUrl, backdropUrl },
    });
    const { offline } = openOmnarr();
    const imagesAsked = () => server.requests.map(({ url }) => url).filter((url) => url.startsWith('http://images/'));
    await offline.start(movie('pilot', 'http://images/backdrop'));
    await reaches(offline, { name: 'finished' });
    expect(imagesAsked()).toEqual(['http://images/backdrop']);
    await offline.start(movie('second'));
    await reaches(offline, { name: 'finished' }, unitId('second'));
    expect(imagesAsked()).toEqual(['http://images/backdrop', posterUrl]);
  });

  test('the phone deleted says so, does not play, and downloads again', async () => {
    await finished();
    closeOmnarr();
    phone.videos.clear();
    const { offline } = openOmnarr();
    await reaches(offline, { name: 'cleared' });
    expect(offline.usage.value).toEqual({ ownBytes: 0, othersBytes: 0 });
    expect(await offline.open(PILOT)).toBeUndefined();
    expect(await offline.start(title('pilot'))).not.toHaveProperty('refused');
    await reaches(offline, { name: 'finished' });
    expect(sameBytes(storedVideo(), VIDEO)).toBe(true);
  });

  test('the phone deletes while omnarr is open says so once it is played', async () => {
    const offline = await finished();
    phone.videos.clear();
    expect(await offline.open(PILOT)).toBeUndefined();
    await reaches(offline, { name: 'cleared' });
  });

  test("is another Viewer's neither to see nor to play nor to remove, only in the total size", async () => {
    await finished(ANA);
    closeOmnarr();
    const { offline: ben } = openOmnarr(BEN);
    await until(() => expect(ben.usage.value).toEqual({ ownBytes: 0, othersBytes: VIDEO.length }));
    expect(ben.downloads.value).toEqual([]);
    expect(await ben.open(PILOT)).toBeUndefined();
    await ben.start(title('pilot'));
    await reaches(ben, { name: 'finished' });
    await ben.remove(PILOT);
    closeOmnarr();
    const { offline: ana } = openOmnarr(ANA);
    await reaches(ana, { name: 'finished' });
    expect(await ana.open(PILOT)).toBeDefined();
  });
});

describe('the intro and credits of a download', () => {
  const FOUND = {
    intro: { startSeconds: 60, endSeconds: 150, source: 'fingerprint' },
    credits: { startSeconds: 2500, endSeconds: 2600, source: 'chapters' },
  } satisfies Markers;
  const OF_NEWER_FILE = { intro: { startSeconds: 5, endSeconds: 95, source: 'fingerprint' } } satisfies Markers;

  const markersOf = async (offline: OfflineDownloads) => (await offline.open(PILOT))?.markers;

  async function finished() {
    const { offline } = openOmnarr();
    await offline.start(title('pilot'));
    await reaches(offline, { name: 'finished' });
    return offline;
  }

  test('are those found while it was waiting, though its subtitles were stored before that', async () => {
    const { offline, comesOnline } = await cutOffAt(10 * MIB);
    expect(phone.extras.size).toBe(1);
    server.markers = FOUND;
    server.cutsAfterBytes = Infinity;
    comesOnline();
    await reaches(offline, { name: 'finished' });
    expect(await markersOf(offline)).toEqual(FOUND);
  });

  test('stay those of the stored file when the server replaces it afterwards', async () => {
    server.markers = FOUND;
    await finished();
    closeOmnarr();
    server.videos = [{ fileId: 'second', bytes: NEWER }];
    server.markers = OF_NEWER_FILE;
    const { offline } = openOmnarr();
    await reaches(offline, { name: 'finished' });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(await markersOf(offline)).toEqual(FOUND);
  });

  test.each([
    ['as a new file', { fileId: 'second', bytes: NEWER }, OF_NEWER_FILE, OF_NEWER_FILE],
    ['on disk, and lists the new size', { fileId: 'first', bytes: NEWER }, OF_NEWER_FILE, OF_NEWER_FILE],
    ['on disk, and still lists the old size and times', { fileId: 'first', bytes: NEWER, listedBytes: VIDEO.length }, FOUND, {}],
  ])('are never the old ones when the server replaces the file %s before it is stored', async (_case, replacement, listed, kept) => {
    server.markers = FOUND;
    const { offline, comesOnline } = await cutOffAt(10 * MIB);
    server.videos = [replacement];
    server.markers = listed;
    server.cutsAfterBytes = Infinity;
    comesOnline();
    await reaches(offline, { name: 'finished' });
    expect(sameBytes(storedVideo(), NEWER)).toBe(true);
    expect(await markersOf(offline)).toEqual(kept);
  });

  test('are none for a copy that finished before downloads kept them, which still opens', async () => {
    await finished();
    closeOmnarr();
    for (const [key, { markers: _markers, ...stored }] of phone.records) phone.records.set(key, stored);
    const { offline } = openOmnarr();
    expect(await markersOf(offline)).toEqual({});
  });
});

describe('support', () => {
  test('without a secure address, or a browser that lacks the storage, it says which', async () => {
    vi.stubGlobal('isSecureContext', false);
    expect(await browserSupport()).toBe('needsHttps');
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('navigator', {});
    expect(await browserSupport()).toBe('noStorage');
  });

  test('an unsupported browser refuses the download with the reason', async () => {
    const { device } = deviceOf(phone, server, ref('needsHttps' as const));
    const offline = offlineDownloads(ANA, device);
    opened.add(offline);
    expect(await offline.start(title('pilot'))).toEqual({ refused: 'needsHttps' });
  });

  test('a storage check that failed is asked again, and downloads then carry on', async () => {
    await cutOffAt(10 * MIB);
    closeOmnarr();
    server.cutsAfterBytes = Infinity;
    const check = vi.fn<() => Promise<OfflineSupport>>().mockRejectedValueOnce(new Error('crashed')).mockResolvedValue('supported');
    const { device } = deviceOf(phone, server, supportFrom(check));
    const offline = offlineDownloads(ANA, device);
    opened.add(offline);
    expect(await offline.start(title('second'))).toEqual({ refused: 'noStorage' });
    await reaches(offline, { name: 'finished' });
  });

  test('a browser that lacks the storage is asked once', async () => {
    const check = vi.fn<() => Promise<OfflineSupport>>().mockResolvedValue('noStorage');
    const support = supportFrom(check);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(support.value).toBe('noStorage');
    expect(check).toHaveBeenCalledTimes(1);
  });

  test('tabs that check the storage at the same moment all find it, and leave no file', async () => {
    const folder = new PrivateFolder();
    vi.stubGlobal('navigator', { storage: { getDirectory: () => Promise.resolve(folder) } });
    vi.stubGlobal('FileSystemFileHandle', { prototype: { createSyncAccessHandle: () => undefined } });
    expect(await Promise.all([storesVideos(), storesVideos(), storesVideos()])).toEqual([true, true, true]);
    expect(folder.files.size).toBe(0);
  });
});

test('a 10 GB file is asked for and written in pieces, never whole', async () => {
  const totalBytes = 10 * 1024 * MIB;
  const slice = new Uint8Array(RANGE_BYTES);
  const asked: number[] = [];
  const written: number[] = [];
  vi.stubGlobal('fetch', (_url: string, { headers }: { headers: { Range: string } }) => {
    const [from, last] = headers.Range.replace('bytes=', '').split('-').map(Number) as [number, number];
    asked.push(last - from + 1);
    const uncopiedBody = new ReadableStream({
      start(controller) {
        controller.enqueue(slice.subarray(0, last - from + 1));
        controller.close();
      },
    });
    return Promise.resolve(new Response(uncopiedBody, { status: 206, headers: { 'Content-Range': `bytes ${from}-${last}/${totalBytes}` } }));
  });
  let record: OfflineRecord | undefined = {
    viewerId: ANA,
    unitId: PILOT,
    addedAt: 0,
    title: title('pilot'),
    file: { fileId: 'huge', format: h264(2160), audio: [], totalBytes, committedBytes: 0 },
    durationSeconds: null,
    preferences: noPreferences(),
    extrasStored: true,
    startedOver: false,
  };
  const outcome = await transfer(
    { key: record, url: 'http://stream/huge' },
    {
      records: { get: () => Promise.resolve(record), update: (_key, change) => Promise.resolve((record = record && change(record))) },
      open: () =>
        Promise.resolve({
          getSize: () => 0,
          truncate: () => undefined,
          write: (bytes) => written.push(bytes.byteLength) && bytes.byteLength,
          flush: () => undefined,
          close: () => undefined,
        }),
    },
    new AbortController().signal,
  );
  expect(outcome).toEqual({ name: 'stored' });
  expect(record?.file.committedBytes).toBe(totalBytes);
  expect(written.reduce((sum, bytes) => sum + bytes, 0)).toBe(totalBytes);
  expect(Math.max(...asked, ...written)).toBeLessThanOrEqual(RANGE_BYTES);
});
