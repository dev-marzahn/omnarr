import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import {
  DEFAULT_LIMITS,
  type LeasedJob,
  RUNG_HEIGHTS,
  RUNG_VIDEO_KBPS,
  type RungHeight,
  type RungPayload,
  type RungResult,
  rungTarget,
} from '@omnarr/contracts';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, test } from 'vite-plus/test';

import { dataLayout, type DataLayout } from '../src/fs/layout.ts';
import { inodeOf } from '../src/fs/space.ts';
import { encodingDetail, RUNG_STEP, rungHandler } from '../src/jobs/rung.ts';
import type { EncodeDeps } from '../src/jobs/staging.ts';
import { rungArgs } from '../src/media/ffmpegArgs.ts';
import { runChild } from '../src/media/prepare.ts';
import { probe, summarize } from '../src/media/probe.ts';
import { rungMismatch } from '../src/media/rungCheck.ts';
import { JobFailure } from '../src/runtime/lease.ts';
import { FakeBackend } from './fakeBackend.ts';
import { MEDIA, mediaTools } from './fixtures/media/tools.ts';

const WORK = 'Show (2019) [tmdbid-123]';
const PRIMARY = 'Show (2019) - S01E02 - Pilot [WEBDL-1080p][h264]-GRP.mkv';
const RUNG = 'Show (2019) - S01E02 - Pilot [WEBDL-1080p][h264]-GRP - 720p.mp4';

let root: string;
let layout: DataLayout;
let backend: FakeBackend;
let runs: string[][];
let progressed: (string | undefined)[];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'omnarr-rung-'));
  layout = dataLayout(root);
  backend = new FakeBackend();
  runs = [];
  progressed = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

const toData = (local: string) => `/data/${relative(root, local)}`;
const season = () => join(layout.series, WORK, 'Season 01');
const rungFolder = () => join(layout.ladder, 'series', WORK, 'Season 01');
const rungPath = () => join(rungFolder(), RUNG);

const handler = (deps: Partial<EncodeDeps> = {}) =>
  rungHandler({
    layout,
    probe,
    run: async (options) => {
      runs.push(options.args);
      return runChild(options);
    },
    backend,
    fetch: async () => Response.json({ storageId: 'storage-1' }),
    freeBytes: async () => 1e12,
    ...deps,
  });
const WEBDL_PROBE = summarize(JSON.parse(readFileSync(join(MEDIA, 'probe', 'webdl.mkv.json'), 'utf8')));
const FITS_PROBE = summarize(JSON.parse(readFileSync(join(MEDIA, 'probe', 'fits.mp4.json'), 'utf8')));
const RUNG_720_PROBE = {
  ...FITS_PROBE,
  streams: FITS_PROBE.streams.map((stream) => (stream.kind === 'video' ? { ...stream, width: 1280, height: 720, bitRateKbps: 2000 } : stream)),
};
const WRONG_1080_PROBE = {
  ...FITS_PROBE,
  streams: FITS_PROBE.streams.map((stream) => (stream.kind === 'video' ? { ...stream, width: 1920, height: 1080, bitRateKbps: 2000 } : stream)),
};
const FAKE_RUNG_MARKER = 'fake-720p-rung';
const FAKE_1080_MARKER = 'fake-1080p-mp4';

const fastProbe: EncodeDeps['probe'] = async (path, signal) => {
  signal.throwIfAborted();
  if (path.endsWith('.mkv')) return WEBDL_PROBE;
  const head = (await readFile(path)).subarray(0, FAKE_RUNG_MARKER.length).toString('utf8');
  if (head === FAKE_RUNG_MARKER) return RUNG_720_PROBE;
  if (head === FAKE_1080_MARKER) return WRONG_1080_PROBE;
  return FITS_PROBE;
};

const fastRun: EncodeDeps['run'] = async (options) => {
  options.signal.throwIfAborted();
  runs.push(options.args);
  await writeFile(options.args.at(-1)!, FAKE_RUNG_MARKER);
};

const fastHandler = (deps: Partial<EncodeDeps> = {}) => handler({ probe: fastProbe, run: fastRun, ...deps });

const ctx = (signal = new AbortController().signal) => ({ signal, progress: (_: number, detail?: string) => void progressed.push(detail) });
const stepsReported = () => progressed.filter((detail, i, all) => detail !== all[i - 1]);

async function placePrimary(fixture = 'webdl.mkv'): Promise<string> {
  await mkdir(season(), { recursive: true });
  const path = join(season(), PRIMARY);
  await copyFile(join(MEDIA, fixture), path);
  return path;
}

async function job(primary: string, overrides: Partial<RungPayload> = {}, height: RungHeight = 720): Promise<LeasedJob> {
  const payload: RungPayload = {
    class: 'rung',
    renditionId: 'r1' as never,
    sourceFileId: 'f1' as never,
    sourcePath: toData(primary),
    sourceInode: inodeOf(await stat(primary)),
    target: rungTarget(height),
    height,
    outputPath: toData(rungPath()),
    ...overrides,
  };
  return backend.lease(payload, 'job1');
}

async function failure(promise: Promise<unknown>): Promise<JobFailure> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(JobFailure);
  return error as JobFailure;
}

const ls = async (dir: string) => (await readdir(dir).catch(() => [])).sort((a, b) => a.localeCompare(b));
const rungResult = (result: unknown) => result as RungResult;

describe.runIf(mediaTools('ffmpeg', 'ffprobe'))('the rung job, with real ffmpeg', () => {
  const realEncodeOnSharedCpu = { timeout: 20_000 };
  test('encodes a 1080p Primary to a 720p Rung through staging and keeps both subtitles', realEncodeOnSharedCpu, async () => {
    const primary = await placePrimary();
    const result = rungResult(await handler()(await job(primary), ctx()));

    const info = await stat(rungPath());
    expect(result).toEqual({ class: 'rung', outputPath: toData(rungPath()), sizeBytes: info.size, inode: inodeOf(info), probe: result.probe });
    const video = result.probe.streams.find((stream) => stream.kind === 'video');
    expect(video).toMatchObject({ codec: 'h264', width: 1280, height: 720, bitDepth: 8, hdr: 'sdr' });
    expect(result.probe.streams.filter((stream) => stream.kind === 'audio')).toMatchObject([{ codec: 'aac', channels: 2 }]);
    expect(result.probe.streams.filter((stream) => stream.kind === 'subtitle')).toMatchObject([{ codec: 'mov_text' }, { codec: 'mov_text' }]);
    expect(result.probe.container).toBe('mp4');
    expect(runs).toHaveLength(1);
    expect(runs[0]!.at(-1)).toBe(join(layout.staging, 'job1', 'rung.mp4'));
    expect(stepsReported()).toEqual([RUNG_STEP.checkingSource, encodingDetail(720), RUNG_STEP.checkingOutput, RUNG_STEP.moving]);
    expect(await ls(layout.staging)).toEqual([]);
    expect(await ls(season())).toEqual([PRIMARY]);
  });
});

describe('the rung job', () => {
  test('a re-run finds the finished Rung and reports it without encoding again', async () => {
    const primary = await placePrimary();
    const first = rungResult(await fastHandler()(await job(primary), ctx()));
    runs = [];
    const again = rungResult(await fastHandler()(await job(primary), ctx()));
    expect(runs).toEqual([]);
    expect(again).toEqual(first);
  });

  test('a Rung made before this Primary arrived, under the same name, is encoded over', async () => {
    const primary = await placePrimary();
    await fastHandler()(await job(primary), ctx());
    const before = new Date(Date.now() - 60_000);
    await utimes(rungPath(), before, before);
    runs = [];
    await fastHandler()(await job(primary), ctx());
    expect(runs).toHaveLength(1);
    expect((await stat(rungPath())).mtimeMs).toBeGreaterThan(before.getTime());
  });

  test('an output that is not the Rung fails the job, uploads its log, and leaves the ladder empty', async () => {
    const primary = await placePrimary();
    const copiesTheSource: EncodeDeps['run'] = async (options) => {
      runs.push(options.args);
      await writeFile(options.logPath, '$ ffmpeg fake\n');
      await writeFile(options.args.at(-1)!, FAKE_1080_MARKER);
    };
    const error = await failure(fastHandler({ run: copiesTheSource })(await job(primary), ctx()));
    expect(error.code).toBe('transcodeFailed');
    expect(error.detail).toBe('Output check failed: its frame is 1080p, not 720p.');
    expect(error.artifactStorageId).toBe('storage-1');
    expect(await ls(rungFolder())).toEqual([]);
    expect(await ls(layout.staging)).toEqual([]);
  });

  test('a leftover file at the Rung path that is unreadable or not the Rung is encoded over', async () => {
    const primary = await placePrimary();
    await mkdir(rungFolder(), { recursive: true });
    await writeFile(rungPath(), 'corrupt');
    const corruptProbe: EncodeDeps['probe'] = async (path, signal) => {
      if (path === rungPath()) throw new JobFailure('fakeOrWrongContent', 'unreadable');
      return fastProbe(path, signal);
    };
    const recovered = rungResult(await fastHandler({ probe: corruptProbe })(await job(primary), ctx()));
    expect(runs).toHaveLength(1);
    expect(recovered.probe.streams.find((stream) => stream.kind === 'video')).toMatchObject({ width: 1280, height: 720 });
    runs = [];
    await copyFile(join(MEDIA, 'fits.mp4'), rungPath());
    const result = rungResult(await fastHandler()(await job(primary), ctx()));
    expect(runs).toHaveLength(1);
    expect(result.probe.streams.find((stream) => stream.kind === 'video')).toMatchObject({ width: 1280, height: 720 });
  });

  test('a cancel stops ffmpeg and removes staging; nothing reaches the ladder', async () => {
    const primary = await placePrimary();
    const controller = new AbortController();
    const run: EncodeDeps['run'] = async (options) => {
      controller.abort('cancelled');
      return fastRun(options);
    };
    await expect(fastHandler({ run })(await job(primary), ctx(controller.signal))).rejects.toBe('cancelled');
    expect(await ls(rungFolder())).toEqual([]);
    expect(await ls(layout.staging)).toEqual([]);
  });
});

describe('the rung job, before it encodes', () => {
  const noRun: EncodeDeps['run'] = async () => {
    throw new Error('ffmpeg must not run');
  };

  test('a Primary that is gone or was replaced fails as pipelineError', async () => {
    const primary = await placePrimary('fits.mp4');
    const leased = await job(primary, { sourceInode: '1:1' });
    expect((await failure(fastHandler({ run: noRun })(leased, ctx()))).detail).toBe(`Source file missing: ${PRIMARY}.`);
    await rm(primary);
    expect((await failure(fastHandler({ run: noRun })(leased, ctx()))).code).toBe('pipelineError');
  });

  test('an output path outside the ladder is refused', async () => {
    const primary = await placePrimary('fits.mp4');
    const leased = await job(primary, { outputPath: toData(join(season(), RUNG)) });
    expect((await failure(fastHandler({ run: noRun })(leased, ctx()))).detail).toBe('A Rung is written only under ladder/.');
  });

  test('without room in staging it fails as diskFull', async () => {
    const primary = await placePrimary();
    const error = await failure(fastHandler({ run: noRun, freeBytes: async () => 1000 })(await job(primary), ctx()));
    expect(error.code).toBe('diskFull');
    expect(await ls(layout.staging)).toEqual([]);
  });

  test("without a duration, staging needs room for the Primary's size", async () => {
    const primary = await placePrimary();
    const needed = (await stat(primary)).size + DEFAULT_LIMITS.freeSpaceMarginBytes;
    const withoutDuration: EncodeDeps['probe'] = async (path, signal) => {
      const { durationMs: _, ...summary } = await fastProbe(path, signal);
      return summary;
    };
    const error = await failure(fastHandler({ run: noRun, probe: withoutDuration, freeBytes: async () => needed - 1 })(await job(primary), ctx()));
    expect(error.detail).toBe(`The 720p Rung needs ${needed} bytes in staging/ (with the margin); ${needed - 1} bytes free.`);
  });
});

describe('rungMismatch', () => {
  const video = (width: number, height: number, over = {}) => ({
    index: 0,
    kind: 'video' as const,
    codec: 'h264',
    default: true,
    forced: false,
    hearingImpaired: false,
    width,
    height,
    bitDepth: 8 as const,
    pixFmt: 'yuv420p',
    interlaced: false,
    frameRate: 24,
    hdr: 'sdr' as const,
    bitRateKbps: 2500,
    ...over,
  });
  const audio = (codec: string, channels: number) => ({
    index: 1,
    kind: 'audio' as const,
    codec,
    default: true,
    forced: false,
    hearingImpaired: false,
    channels,
  });
  const movText = { index: 2, kind: 'subtitle' as const, codec: 'mov_text', default: false, forced: false, hearingImpaired: false, format: 'text' as const };
  const source = { container: 'matroska' as const, durationMs: 60_000, streams: [video(1920, 1080, { codec: 'hevc' }), audio('eac3', 6), audio('aac', 2)] };
  const rung = (...streams: Parameters<typeof rungMismatch>[1]['streams']) => ({ container: 'mp4' as const, durationMs: 60_000, streams });

  test('a 720p H.264 SDR picture with one AAC stereo track and embedded text subtitles is the Rung', () => {
    expect(rungMismatch(source, rung(video(1280, 720), audio('aac', 2), movText), 720)).toBeUndefined();
    expect(rungMismatch(source, rung(video(1280, 532), audio('aac', 2)), 720)).toBeUndefined();
  });

  test('another frame class, every audio track, HDR, a higher bit rate or a short duration is not', () => {
    expect(rungMismatch(source, rung(video(1920, 1080), audio('aac', 2)), 720)).toBe('its frame is 1080p, not 720p');
    expect(rungMismatch(source, rung(video(1280, 720), audio('aac', 2), audio('aac', 2)), 720)).toBe('it has 2 audio streams, not 1');
    expect(rungMismatch(source, rung(video(1280, 720, { hdr: 'hdr10' }), audio('aac', 2)), 720)).toBe("it doesn't fit the 720p Rung (video)");
    expect(rungMismatch(source, rung(video(1280, 720, { bitRateKbps: 9000 }), audio('aac', 2)), 720)).toBe("it doesn't fit the 720p Rung (video)");
    expect(rungMismatch(source, { ...rung(video(1280, 720), audio('aac', 2)), durationMs: 30_000 }, 720)).toBe("its duration is 30 s, the source's 60 s");
  });

  const FRAMES: Record<RungHeight, [number, number]> = { 1080: [1920, 1080], 720: [1280, 720], 480: [852, 480] };
  const atRate = (height: RungHeight, durationMs: number, bitRateKbps: number) => {
    const [width, frameHeight] = FRAMES[height];
    return { container: 'mp4' as const, durationMs, streams: [video(width, frameHeight, { bitRateKbps }), audio('aac', 2)] };
  };

  const flagKbps = (args: string[], flag: string) => Number(args[args.indexOf(flag) + 1]!.replace(/k$/, ''));

  test('any Rung height and duration that overshoots its -maxrate by a whole -bufsize still passes rungMismatch', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...RUNG_HEIGHTS), fc.integer({ min: 1_000, max: 7_200_000 }), (height, durationMs) => {
        const src = { ...source, durationMs };
        const args = rungArgs('/in.mkv', src, height, '/out.mp4');
        const maxrateKbps = flagKbps(args, '-maxrate');
        const bufsizeKbps = flagKbps(args, '-bufsize');
        const worstKbps = Math.ceil(maxrateKbps + bufsizeKbps / (durationMs / 1000));
        expect(rungMismatch(src, atRate(height, durationMs, worstKbps), height)).toBeUndefined();
      }),
      { numRuns: 40 },
    );
  });

  test("QA's grainy 120 s film: the 480p encode that landed 4 kbps over a -maxrate of the cap now lands under the cap", () => {
    const durationMs = 120_000;
    const overshootKbps = 1204 - RUNG_VIDEO_KBPS[480];
    const maxrateKbps = flagKbps(rungArgs('/in.mkv', { ...source, durationMs }, 480, '/out.mp4'), '-maxrate');
    expect(rungMismatch({ ...source, durationMs }, atRate(480, durationMs, maxrateKbps + overshootKbps), 480)).toBeUndefined();
    expect(rungMismatch({ ...source, durationMs }, atRate(480, durationMs, 1204), 480)).toBe("it doesn't fit the 480p Rung (video)");
  });
});
