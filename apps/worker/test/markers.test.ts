import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

import type { Markers, MarkersJobFile, WorkKind } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test } from 'vite-plus/test';

import { dataLayout, type DataLayout } from '../src/fs/layout.ts';
import { inodeOf } from '../src/fs/space.ts';
import { MARKERS_STEP, type MarkersDeps, markersHandler } from '../src/jobs/markers.ts';
import { type Fingerprint, fingerprint, POINT_SECONDS } from '../src/media/fingerprint.ts';
import { sharedStretches } from '../src/media/sharedStretches.ts';
import { type Chapter, readTimeline } from '../src/media/timeline.ts';
import { JobFailure } from '../src/runtime/lease.ts';
import { expectMarker, expectThemeAt } from './expectMarker.ts';
import { FakeBackend } from './fakeBackend.ts';
import { SEASON } from './fixtures/media/season.ts';
import { ffmpegMuxer, MEDIA, mediaTools, REAL_FFMPEG_ON_SHARED_CPU } from './fixtures/media/tools.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

let root: string;
let layout: DataLayout;
let progressed: Set<string | undefined>;
let logged: string[];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'omnarr-markers-'));
  layout = dataLayout(root);
  progressed = new Set();
  logged = [];
  await mkdir(season(), { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const season = () => join(layout.series, 'Show (2019)', 'Season 01');

type JobOptions = { deps: Pick<MarkersDeps, 'readTimeline' | 'fingerprint'>; workKind?: WorkKind; signal?: AbortSignal };

async function markersByFile(files: MarkersJobFile[], { deps, workKind = 'series', signal = new AbortController().signal }: JobOptions) {
  const handler = markersHandler({ layout, log: (line) => logged.push(line), ...deps });
  const job = new FakeBackend().lease({ class: 'markers', workKind, files }, 'job1');
  const result = await handler(job, { signal, progress: (_, detail) => progressed.add(detail) });
  if (result.class !== 'markers') throw new Error(`a ${result.class} result`);
  return Object.fromEntries(result.files.map((file): [string, Markers] => [file.fileId, file.markers]));
}

async function libraryFile(name: string): Promise<MarkersJobFile> {
  const path = join(season(), name);
  return { fileId: name as never, path: join('/data', relative(root, path)), inode: inodeOf(await stat(path)), needsMarkers: true };
}

async function libraryListing(): Promise<string[]> {
  const names = await readdir(layout.library, { recursive: true });
  return await Promise.all(names.sort().map(async (name) => `${name} ${(await stat(join(layout.library, name))).mtimeMs}`));
}

const ffmpeg = (...args: string[]) => promisify(execFile)('ffmpeg', ['-v', 'error', ...args]);

describe.runIf(mediaTools('ffmpeg', 'ffprobe') && ffmpegMuxer('chromaprint'))('the markers job, with real ffmpeg', REAL_FFMPEG_ON_SHARED_CPU, () => {
  const real = { deps: { readTimeline, fingerprint } };
  const EPISODES = ['episode-1.mkv', 'episode-2.mkv', 'episode-3.mkv'];
  const [FIRST, SECOND, THIRD] = SEASON;
  const placeEpisode = async (name: string) => {
    await copyFile(join(MEDIA, 'season', name), join(season(), name));
    return await libraryFile(name);
  };
  const placeSeason = () => Promise.all(EPISODES.map(placeEpisode));

  test('finds an opening at different offsets, one after a cold open, and the shared ending, and leaves the library as it was', async () => {
    const files = await placeSeason();
    const before = await libraryListing();
    const markers = await markersByFile(files, real);
    for (const { number, openingAt, endingAt } of SEASON) {
      const found = markers[`episode-${number}.mkv`];
      expectThemeAt(found?.intro, openingAt);
      expectThemeAt(found?.credits, endingAt);
    }
    expect(await libraryListing()).toEqual(before);
  });

  test('an episode with only an intro chapter still gets its credits from the sound', async () => {
    const files = await placeSeason();
    const chapters = join(root, 'chapters.txt');
    await writeFile(
      chapters,
      ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1\nSTART=2\nEND=22\ntitle=Opening\n[CHAPTER]\nTIMEBASE=1/1\nSTART=22\nEND=160\ntitle=Episode\n',
    );
    const [plain, titled] = [join(MEDIA, 'season', 'episode-1.mkv'), join(season(), 'titled.mkv')];
    await ffmpeg('-i', plain, '-i', chapters, '-map', '0', '-map_chapters', '1', '-c', 'copy', titled);
    const markers = await markersByFile([await libraryFile('titled.mkv'), ...files.slice(1)], real);
    expect(markers['titled.mkv']?.intro).toEqual({ startSeconds: 2, endSeconds: 22, source: 'chapters' });
    expectThemeAt(markers['titled.mkv']?.credits, FIRST.endingAt);
  });

  test('an unreadable file and one without sound are skipped, and the others are still reported', async () => {
    const files = await placeSeason();
    await writeFile(join(season(), 'broken.mkv'), 'not a video');
    const silent = join(season(), 'silent.mkv');
    await ffmpeg('-i', join(MEDIA, 'season', 'episode-1.mkv'), '-an', '-c', 'copy', silent);
    const markers = await markersByFile([await libraryFile('broken.mkv'), await libraryFile('silent.mkv'), ...files], real);
    expect(Object.keys(markers)).toEqual(EPISODES);
    expectThemeAt(markers['episode-1.mkv']?.intro, FIRST.openingAt);
  });

  test('episodes cut off part way are left out and nothing is kept of them, and the others are still marked', async () => {
    const whole = await Promise.all(EPISODES.slice(1).map(placeEpisode));
    const bytes = await readFile(join(MEDIA, 'season', 'episode-1.mkv'));
    const cutTo = async (share: number) => {
      const name = `cut-to-${share}.mkv`;
      await writeFile(join(season(), name), bytes.subarray(0, bytes.length * share));
      return await libraryFile(name);
    };
    const markers = await markersByFile([await cutTo(0.6), await cutTo(0.9), ...whole], real);
    expect(Object.keys(markers)).toEqual(EPISODES.slice(1));
    expectThemeAt(markers['episode-2.mkv']?.intro, SECOND.openingAt);
    expectThemeAt(markers['episode-3.mkv']?.credits, THIRD.endingAt);
    const printsOfWholeEpisodes = whole.length * 2;
    expect(await readdir(layout.fingerprints)).toHaveLength(printsOfWholeEpisodes);
  });

  test('an episode with damaged sound near its end is left out, and the others are still marked', async () => {
    const damage = "noise=amount='if(between(pts*tb,100,131),8,0)'";
    const source = join(MEDIA, 'season', 'episode-1.mkv');
    await ffmpeg('-i', source, '-c', 'copy', '-bsf:a', damage, join(season(), 'damaged.mkv'));
    const whole = await Promise.all(EPISODES.slice(1).map(placeEpisode));
    const markers = await markersByFile([await libraryFile('damaged.mkv'), ...whole], real);
    expect(Object.keys(markers)).toEqual(EPISODES.slice(1));
    expectThemeAt(markers['episode-2.mkv']?.credits, SECOND.endingAt);
  });

  test('episodes whose sound ends before the picture are reported with what was heard, and an empty print is not kept', async () => {
    const withSoundUntil = async (name: string, seconds: number) => {
      const source = join(MEDIA, 'season', name);
      const inputs = ['-i', source, '-t', `${seconds}`, '-i', source];
      await ffmpeg(...inputs, '-map', '0:v', '-map', '1:a', '-c', 'copy', join(season(), name));
      return await libraryFile(name);
    };
    const files = [await withSoundUntil('episode-1.mkv', 150), await withSoundUntil('episode-2.mkv', 60), await placeEpisode('episode-3.mkv')];
    const markers = await markersByFile(files, real);
    expect(Object.keys(markers)).toEqual(EPISODES);
    expectMarker(markers['episode-1.mkv']?.credits, FIRST.endingAt, 150);
    expectThemeAt(markers['episode-2.mkv']?.intro, SECOND.openingAt);
    expect(markers['episode-2.mkv']?.credits).toBeUndefined();
    const printsWithSound = files.length * 2 - 1;
    expect(await readdir(layout.fingerprints)).toHaveLength(printsWithSound);
  });

  test('two unrelated episodes that each go silent for 19 s are not marked', async () => {
    const storyOnly = ['-ss', '31', '-t', '93'];
    const silencedAt = async (name: string, silentAt: number) => {
      const silence = `volume=0:enable='between(t,${silentAt},${silentAt + 19})'`;
      const source = join(MEDIA, 'season', name);
      await ffmpeg(...storyOnly, '-i', source, '-vn', '-af', silence, '-c:a', 'libopus', join(season(), name));
      return await libraryFile(name);
    };
    const files = [await silencedAt('episode-1.mkv', 1), await silencedAt('episode-2.mkv', 3)];
    expect(await markersByFile(files, real)).toEqual({ 'episode-1.mkv': {}, 'episode-2.mkv': {} });
  });

  test('a cancel while ffmpeg runs stops it and leaves no partial fingerprint', async () => {
    const files = await placeSeason();
    const controller = new AbortController();
    const cancelledMidway: MarkersDeps['fingerprint'] = (path, audioStream, window, signal) => {
      const reading = fingerprint(path, audioStream, window, signal);
      controller.abort('cancelled');
      return reading;
    };
    await expect(markersByFile(files, { deps: { readTimeline, fingerprint: cancelledMidway }, signal: controller.signal })).rejects.toBeDefined();
    expect(await readdir(layout.fingerprints).catch(() => [])).toEqual([]);
  });

  test('a cancelled read ends only once its ffmpeg is gone', async () => {
    const pipe = join(root, 'endless.mkv');
    await promisify(execFile)('mkfifo', [pipe]);
    const controller = new AbortController();
    const reading = fingerprint(pipe, 0, { startSeconds: 0, lengthSeconds: 60 }, controller.signal);
    const [writer] = await Promise.all([open(pipe, 'w').finally(() => controller.abort('cancelled')), expect(reading).rejects.toBeDefined()]);
    const openWithoutWaiting = () =>
      open(pipe, constants.O_WRONLY | constants.O_NONBLOCK).then(
        (handle) => handle.close(),
        (error: NodeJS.ErrnoException) => error.code,
      );
    const NOBODY_READS = 'ENXIO';
    expect(await openWithoutWaiting()).toBe(NOBODY_READS);
    await writer.close();
  });
});

type Sound = { tune: string; seconds: number };
type FakeEpisode = { head?: Sound[]; tail?: Sound[]; chapters?: Chapter[]; silent?: true };

const FAKE_SECONDS = 1600;
const WINDOW_SECONDS = FAKE_SECONDS / 4;
const TAIL_START = FAKE_SECONDS - WINDOW_SECONDS;

function tunePoints(tune: string, count: number): number[] {
  let state = Buffer.from(tune).reduce((hash, byte) => Math.imul(hash ^ byte, 0x01000193), 0x811c9dc5) >>> 0;
  return Array.from({ length: count }, () => {
    state = (state + 0x6d2b79f5) >>> 0;
    const mixed = Math.imul(state ^ (state >>> 15), state | 1);
    return (mixed ^ (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ (mixed >>> 14)) >>> 0;
  });
}

function printOf(sounds: Sound[], filler: string): Fingerprint {
  const length = Math.round(WINDOW_SECONDS / POINT_SECONDS);
  const points = sounds.flatMap(({ tune, seconds }) => tunePoints(tune, Math.round(seconds / POINT_SECONDS)));
  return new Uint32Array([...points, ...tunePoints(filler, length)].slice(0, length));
}

const story = (name: string, seconds: number): Sound => ({ tune: `story ${name}`, seconds });
const opening: Sound = { tune: 'opening', seconds: 60 };
const ending: Sound = { tune: 'ending', seconds: 60 };
const sponsorCards: Sound = { tune: 'cards', seconds: 30 };

function fakeSeason(episodes: Record<string, FakeEpisode>) {
  const reads: string[] = [];
  const nameOf = (path: string) => path.split('/').at(-1)!;
  const deps: JobOptions['deps'] = {
    readTimeline: async (path) => {
      const { chapters = [], silent } = episodes[nameOf(path)]!;
      return { durationSeconds: FAKE_SECONDS, chapters, audioStream: silent ? undefined : 1 };
    },
    fingerprint: async (path, _, { startSeconds }) => {
      const name = nameOf(path);
      const part = startSeconds === 0 ? 'head' : 'tail';
      reads.push(`${name} ${part}`);
      return printOf(episodes[name]![part] ?? [], `${name} ${part}`);
    },
  };
  const place = (name: string) => writeFile(join(season(), name), name).then(() => libraryFile(name));
  return { deps, reads, place, placeAll: () => Promise.all(Object.keys(episodes).map(place)) };
}

const plainEpisode = (name: string, openingAt: number): FakeEpisode => ({
  head: [story(name, openingAt), opening],
  tail: [story(`${name} end`, 300 - openingAt), ending],
});

describe('the markers job', () => {
  test('two episodes that share an opening and an ending are both marked, each at its own place', async () => {
    const { deps, placeAll } = fakeSeason({ e1: plainEpisode('e1', 10), e2: plainEpisode('e2', 200) });
    const markers = await markersByFile(await placeAll(), { deps });
    expectMarker(markers.e1?.intro, 10, 70);
    expectMarker(markers.e2?.intro, 200, 260);
    expectMarker(markers.e1?.credits, TAIL_START + 290, TAIL_START + 350);
    expectMarker(markers.e2?.credits, TAIL_START + 100, TAIL_START + 160);
    expect(progressed).toEqual(new Set(Object.values(MARKERS_STEP)));
  });

  test('one episode, or episodes that share nothing, are reported without markers', async () => {
    const { deps, placeAll } = fakeSeason({ e1: plainEpisode('e1', 10), other: { head: [story('other', 300)] } });
    const files = await placeAll();
    expect(await markersByFile(files.slice(0, 1), { deps })).toEqual({ e1: {} });
    expect(await markersByFile(files, { deps })).toEqual({ e1: {}, other: {} });
  });

  test('a film is marked from its chapters only, and its sound is never read', async () => {
    const chapters = [
      { startSeconds: 0, endSeconds: 1500, title: 'Film' },
      { startSeconds: 1500, endSeconds: 1600, title: 'End Credits' },
    ];
    const { deps, reads, placeAll } = fakeSeason({ titled: { chapters }, plain: {} });
    const markers = await markersByFile(await placeAll(), { deps, workKind: 'movie' });
    expect(markers).toEqual({ titled: { credits: { startSeconds: 1500, endSeconds: 1600, source: 'chapters' } }, plain: {} });
    expect(reads).toEqual([]);
  });

  test('sponsor cards shared by the first two episodes stop being an intro once a third shares the opening with one of them', async () => {
    const { deps, placeAll } = fakeSeason({
      e1: { head: [sponsorCards, story('e1', 60)] },
      e2: { head: [sponsorCards, story('e2', 100), opening] },
      e3: { head: [story('e3', 40), opening] },
      e4: { head: [story('e4', 80), opening] },
    });
    const files = await placeAll();
    const two = await markersByFile(files.slice(0, 2), { deps });
    expectMarker(two.e1?.intro, 0, 30);
    expectMarker(two.e2?.intro, 0, 30);
    expect(await markersByFile(files.slice(0, 3), { deps })).toEqual({ e1: {}, e2: {}, e3: {} });
    const four = await markersByFile(files, { deps });
    expect(four.e1).toEqual({});
    expectMarker(four.e2?.intro, 130, 190);
    expectMarker(four.e3?.intro, 40, 100);
  });

  test('an episode with only a credits chapter still gets its intro from the sound', async () => {
    const chapters = [
      { startSeconds: 0, endSeconds: 1500, title: 'Episode' },
      { startSeconds: 1500, endSeconds: 1600, title: 'Ending' },
    ];
    const { deps, placeAll } = fakeSeason({ e1: { ...plainEpisode('e1', 10), chapters }, e2: plainEpisode('e2', 50) });
    const markers = await markersByFile(await placeAll(), { deps });
    expect(markers.e1?.credits).toEqual({ startSeconds: 1500, endSeconds: 1600, source: 'chapters' });
    expectMarker(markers.e1?.intro, 10, 70);
  });

  test('a missing file, a replaced one and one without sound are left out, and the others are still marked', async () => {
    const { deps, placeAll } = fakeSeason({
      e1: plainEpisode('e1', 10),
      e2: plainEpisode('e2', 50),
      missing: plainEpisode('missing', 20),
      replaced: plainEpisode('replaced', 30),
      silent: { silent: true },
    });
    const files = await placeAll();
    await rm(join(season(), 'missing'));
    const asQueued = files.map((file) => (file.fileId === ('replaced' as never) ? { ...file, inode: '1:1' } : file));
    const markers = await markersByFile(asQueued, { deps });
    expect(Object.keys(markers)).toEqual(['e1', 'e2']);
    expectMarker(markers.e1?.intro, 10, 70);
    expect(logged).toEqual(["job job1: 3 of 5 files couldn't be read"]);
  });

  test('a file whose sound could not be read this time is left out, so its stored markers stay', async () => {
    const { deps, placeAll } = fakeSeason({ e1: plainEpisode('e1', 10), e2: plainEpisode('e2', 50), e3: plainEpisode('e3', 90) });
    const flaky: MarkersDeps['fingerprint'] = async (path, ...rest) => {
      if (path.endsWith('e3')) throw new JobFailure('fakeOrWrongContent', 'unreadable');
      return await deps.fingerprint(path, ...rest);
    };
    expect(Object.keys(await markersByFile(await placeAll(), { deps: { ...deps, fingerprint: flaky } }))).toEqual(['e1', 'e2']);
  });

  test('a file that needs no markers helps the others and is not reported', async () => {
    const { deps, placeAll } = fakeSeason({ e1: plainEpisode('e1', 10), e2: plainEpisode('e2', 50) });
    const [first, second] = await placeAll();
    const markers = await markersByFile([{ ...first!, needsMarkers: false }, second!], { deps });
    expect(Object.keys(markers)).toEqual(['e2']);
    expectMarker(markers.e2?.intro, 50, 110);
  });

  test('a cancel between two comparisons ends the job', async () => {
    const { deps, placeAll } = fakeSeason({ e1: plainEpisode('e1', 10), e2: plainEpisode('e2', 50), e3: plainEpisode('e3', 90) });
    const files = await placeAll();
    await markersByFile(files, { deps });
    const controller = new AbortController();
    const running = markersHandler({ layout, log: () => {}, ...deps })(new FakeBackend().lease({ class: 'markers', workKind: 'series', files }), {
      signal: controller.signal,
      progress: (_, detail) => {
        if (detail === MARKERS_STEP.comparing) setImmediate(() => controller.abort('cancelled'));
      },
    });
    await expect(running).rejects.toBe('cancelled');
  });
});

describe('the shared stretches of a long season', () => {
  const markedWhenPartnersAre = async (episodesApart: number) => {
    const partners = [0, episodesApart];
    const prints = Array.from({ length: episodesApart + 1 }, (_, episode): [string, Fingerprint] => {
      const sound = partners.includes(episode) ? 'opening' : `opening of ${episode}`;
      return [`e${episode}`, new Uint32Array([...tunePoints(`story ${episode}`, 20), ...tunePoints(sound, 200)])];
    });
    const comparing = { longestSeconds: 150, signal: new AbortController().signal, onProgress: () => {} };
    return [...(await sharedStretches(new Map(prints), comparing)).keys()];
  };

  test('episodes up to 24 apart are partners, and ones further apart are not', async () => {
    expect(await markedWhenPartnersAre(24)).toEqual(['e0', 'e24']);
    expect(await markedWhenPartnersAre(25)).toEqual([]);
  });
});

describe('the kept fingerprints', () => {
  const EPISODES = { e1: plainEpisode('e1', 10), e2: plainEpisode('e2', 50), e3: plainEpisode('e3', 90) };

  test('a new episode reads only its own sound, and an earlier one whose file is gone still counts as a partner', async () => {
    const { deps, reads, placeAll } = fakeSeason(EPISODES);
    const files = await placeAll();
    await markersByFile(files.slice(0, 1), { deps });
    reads.length = 0;
    await rm(join(season(), 'e1'));
    const markers = await markersByFile(files.slice(0, 2), { deps });
    expect(reads).toEqual(['e2 head', 'e2 tail']);
    expect(Object.keys(markers)).toEqual(['e2']);
    expectMarker(markers.e2?.intro, 50, 110);
  });

  test('a deleted or damaged cache is made again, outside the library', async () => {
    const { deps, reads, placeAll } = fakeSeason(EPISODES);
    const files = await placeAll();
    const found = await markersByFile(files, { deps });
    const kept = await readdir(layout.fingerprints);
    expect(kept).toHaveLength(6);
    await writeFile(join(layout.fingerprints, kept[0]!), '');
    reads.length = 0;
    expect(await markersByFile(files, { deps })).toEqual(found);
    expect(reads).toHaveLength(1);
    await rm(layout.fingerprints, { recursive: true });
    expect(await markersByFile(files, { deps })).toEqual(found);
    expect(await readdir(season())).toEqual(['e1', 'e2', 'e3']);
  });

  test('a job deletes the fingerprints unused for 90 days, of any season, and keeps those it used', async () => {
    const { deps, reads, placeAll } = fakeSeason(EPISODES);
    const files = await placeAll();
    await markersByFile(files, { deps });
    const aged = new Date(Date.now() - 91 * DAY_MS);
    for (const name of await readdir(layout.fingerprints)) await utimes(join(layout.fingerprints, name), aged, aged);
    const recent = new Date(Date.now() - 89 * DAY_MS);
    await writeFile(join(layout.fingerprints, 'another season'), 'recent');
    await utimes(join(layout.fingerprints, 'another season'), recent, recent);
    reads.length = 0;
    await markersByFile(files.slice(0, 2), { deps });
    expect(reads).toEqual([]);
    const left = await readdir(layout.fingerprints);
    expect(left).toHaveLength(5);
    expect(left).toContain('another season');
  });

  test('an id made of path parts never leaves the cache folder', async () => {
    const { deps, placeAll } = fakeSeason({ e1: plainEpisode('e1', 10), e2: plainEpisode('e2', 50) });
    const files = await placeAll();
    await markersByFile(
      [
        { ...files[0]!, fileId: '../library/x' as never },
        { ...files[1]!, fileId: '' as never },
      ],
      { deps },
    );
    expect(await readdir(layout.fingerprints)).toHaveLength(4);
    expect((await readdir(root)).sort()).toEqual(['fingerprints', 'library']);
    expect(await readFile(join(season(), 'e1'), 'utf8')).toBe('e1');
  });
});
