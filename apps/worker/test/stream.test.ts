import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { REMUX_START_HEADER, REMUX_START_PARAM, signStreamToken, STREAM_TOKEN_LIFETIME_MS, type StreamClaims, streamPath } from '@omnarr/contracts/stream';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { dataLayout } from '../src/fs/layout.ts';
import { ffmpegRemux, firstPresentationSeconds, MAX_REMUX_STREAMS, MAX_START_PROBES, type Remux } from '../src/stream/remux.ts';
import { servedFile } from '../src/stream/servedFile.ts';
import { servedRootsOf, streamServer } from '../src/stream/server.ts';
import { cachedSubtitles, ffmpegWebVtt, type WebVttConverter } from '../src/stream/webVtt.ts';
import { MEDIA, mediaTools } from './fixtures/media/tools.ts';

const SECRET = 'test-stream-signing-secret-0123456789';
const NOW = 1_800_000_000_000;
const BYTES = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

let root: string;
let library: string;
let movie: string;
let rung: string;
let server: Server;
let base: string;
const conversions: { path: string; track: number | undefined }[] = [];
const fakeWebVtt: WebVttConverter = async (path, track) => {
  conversions.push({ path, track });
  return track === 99 ? undefined : Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\nHallo\n');
};

type Remuxed = { path: string; audio: number; at: number; child: ChildProcess };
const KEYFRAME_EVERY_SECONDS = 5;
const NO_KEYFRAME_AFTER = 900;
const PROBE_HANGS_AT = 777;
const AUDIO_WITHOUT_FFMPEG = 99;
const remuxes: Remuxed[] = [];
const remuxStarts: { path: string; at: number }[] = [];
const abortedProbes: number[] = [];
const untilAborted = (signal: AbortSignal, at: number) =>
  new Promise<undefined>((resolve) =>
    signal.addEventListener('abort', () => {
      abortedProbes.push(at);
      resolve(undefined);
    }),
  );
const endlessRemux: Remux = {
  startSeconds: async (path, at, signal) => {
    remuxStarts.push({ path, at });
    if (at === PROBE_HANGS_AT) return untilAborted(signal, at);
    return at > NO_KEYFRAME_AFTER ? undefined : Math.floor(at / KEYFRAME_EVERY_SECONDS) * KEYFRAME_EVERY_SECONDS;
  },
  stream: (path, audio, at) => {
    const command = audio === AUDIO_WITHOUT_FFMPEG ? join(tmpdir(), 'no-such-ffmpeg') : 'yes';
    const child = spawn(command, ['remuxed'], { stdio: ['ignore', 'pipe', 'ignore'] });
    remuxes.push({ path, audio, at, child });
    return child;
  },
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'omnarr-stream-')));
  library = join(root, 'data/library');
  mkdirSync(join(library, 'movies/Film (2020)'), { recursive: true });
  mkdirSync(join(root, 'data/downloads'), { recursive: true });
  movie = join(library, 'movies/Film (2020)/Film (2020).mkv');
  writeFileSync(movie, BYTES);
  writeFileSync(join(library, 'movies/Film (2020)/Film (2020).en.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHello\n');
  writeFileSync(join(library, 'empty.mkv'), '');
  writeFileSync(join(root, 'data/downloads/private.mkv'), 'not in the library');
  mkdirSync(join(root, 'data/ladder/movies/Film (2020)'), { recursive: true });
  rung = join(root, 'data/ladder/movies/Film (2020)/Film (2020) - 720p.mp4');
  writeFileSync(rung, 'a 720p Rung');
  mkdirSync(join(root, 'data/originals'), { recursive: true });
  writeFileSync(join(root, 'data/originals/Film (2020).mkv'), 'kept, not served');
  writeFileSync(join(root, 'data/library-other.mkv'), 'beside the library');
  symlinkSync(join(root, 'data/downloads/private.mkv'), join(library, 'link-out.mkv'));
  server = streamServer({
    secret: SECRET,
    servedRoots: servedRootsOf(dataLayout(join(root, 'data'))),
    web: { webPort: '3000' },
    subtitles: cachedSubtitles(fakeWebVtt, { maxRuns: 2, maxBytes: 1024 * 1024 }),
    remux: endlessRemux,
    now: () => NOW,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

const claims = (overrides: Partial<StreamClaims> = {}): StreamClaims =>
  ({ viewerId: 'viewer-1', path: movie, kind: 'file', exp: NOW + STREAM_TOKEN_LIFETIME_MS, ...overrides }) as StreamClaims;
const urlFor = async (claim: StreamClaims, secret = SECRET) => `${base}${streamPath(claim.kind, await signStreamToken(claim, secret))}`;
const get = async (claim: StreamClaims, init: RequestInit = {}) => fetch(await urlFor(claim), init);

describe('GET /v1/file/<token>', () => {
  test('serves the whole file with Accept-Ranges and its type', async () => {
    const response = await get(claims());
    expect(response.status).toBe(200);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-type')).toBe('video/x-matroska');
    expect(response.headers.get('content-length')).toBe('1000');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BYTES);
  });

  test("serves a Rung from the ladder, the Player's other heights", async () => {
    const response = await get(claims({ path: rung }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(await response.text()).toBe('a 720p Rung');
  });

  test.each([
    ['bytes=0-99', 0, 99],
    ['bytes=900-', 900, 999],
    ['bytes=-10', 990, 999],
    ['bytes=500-5000', 500, 999],
    ['bytes=999-999', 999, 999],
  ])('%s answers 206 with that part', async (range, start, end) => {
    const response = await get(claims(), { headers: { Range: range } });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(`bytes ${start}-${end}/1000`);
    expect(response.headers.get('content-length')).toBe(String(end - start + 1));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BYTES.subarray(start, end + 1));
  });

  test.each(['bytes=1000-', 'bytes=5000-6000', 'bytes=-0'])('%s is out of range: 416', async (range) => {
    const response = await get(claims(), { headers: { Range: range } });
    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */1000');
  });

  test.each(['bytes=10-5', 'bytes=0-1,5-6', 'items=0-5', 'bytes=-'])('%s is not a range this serves: the whole file', async (range) => {
    const response = await get(claims(), { headers: { Range: range } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('1000');
  });

  test('an empty file: 200 with no body, and any range is out of range', async () => {
    const empty = claims({ path: join(library, 'empty.mkv') });
    expect((await get(empty)).status).toBe(200);
    expect((await get(empty, { headers: { Range: 'bytes=0-' } })).status).toBe(416);
  });

  test('HEAD answers the headers without the body', async () => {
    const response = await get(claims(), { method: 'HEAD', headers: { Range: 'bytes=0-9' } });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-9/1000');
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  test('a file the library no longer has: 404', async () => {
    expect((await get(claims({ path: join(library, 'movies/gone.mkv') }))).status).toBe(404);
  });
});

describe('a bad token gets 403 with no detail', () => {
  const refused = async (response: Response) => {
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('');
  };

  test('missing', async () => {
    await refused(await fetch(`${base}/v1/file/`));
    await refused(await fetch(`${base}/v1/subtitle/`));
  });

  test('tampered', async () => {
    const url = await urlFor(claims());
    await refused(await fetch(`${url.slice(0, -2)}${url.endsWith('A') ? 'BB' : 'AA'}`));
  });

  test('signed with another secret', async () => {
    await refused(await fetch(await urlFor(claims(), 'another-secret-entirely')));
  });

  test('expired', async () => {
    await refused(await get(claims({ exp: NOW })));
  });

  test('a file token on the subtitle route, and a subtitle token on the file route', async () => {
    const fileToken = await signStreamToken(claims(), SECRET);
    const subtitleToken = await signStreamToken(claims({ kind: 'subtitle', track: 2 }), SECRET);
    await refused(await fetch(`${base}${streamPath('subtitle', fileToken)}`));
    await refused(await fetch(`${base}${streamPath('file', subtitleToken)}`));
  });

  test.each([
    ['a path with .. out of the library', () => join(library, '../downloads/private.mkv')],
    ['a path in another area of /data', () => join(root, 'data/downloads/private.mkv')],
    ['a kept original', () => join(root, 'data/originals/Film (2020).mkv')],
    ['a sibling whose name starts like the library', () => join(root, 'data/library-other.mkv')],
    ['the library folder itself', () => library],
    ['a link in the library to a file outside it', () => join(library, 'link-out.mkv')],
    ['a missing path outside the library', () => '/etc/no-such-file'],
  ])('a signed token never reaches %s', async (_, path) => {
    await refused(await get(claims({ path: path() })));
  });
});

describe('GET /v1/subtitle/<token>', () => {
  test('a sidecar file as WebVTT', async () => {
    const sidecar = join(library, 'movies/Film (2020)/Film (2020).en.srt');
    const response = await get(claims({ kind: 'subtitle', path: sidecar }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/vtt; charset=utf-8');
    expect(await response.text()).toMatch(/^WEBVTT/);
    expect(conversions.at(-1)).toEqual({ path: sidecar, track: undefined });
  });

  test('an embedded track as WebVTT', async () => {
    expect((await get(claims({ kind: 'subtitle', track: 2 }))).status).toBe(200);
    expect(conversions.at(-1)).toEqual({ path: movie, track: 2 });
  });

  test('a track that converts to nothing: 404', async () => {
    expect((await get(claims({ kind: 'subtitle', track: 99 }))).status).toBe(404);
  });

  test('a second request for the same track does not convert again', async () => {
    const before = conversions.length;
    expect(await (await get(claims({ kind: 'subtitle', track: 3 }))).text()).toMatch(/^WEBVTT/);
    expect(await (await get(claims({ kind: 'subtitle', track: 3 }))).text()).toMatch(/^WEBVTT/);
    expect(conversions.length).toBe(before + 1);
  });

  test('HEAD is not a subtitle method: 405, and nothing converts', async () => {
    const before = conversions.length;
    const response = await get(claims({ kind: 'subtitle', track: 4 }), { method: 'HEAD' });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, OPTIONS');
    expect(conversions.length).toBe(before);
  });
});

describe('cachedSubtitles', () => {
  const file = { path: '/data/library/a.mkv', size: 10, mtimeMs: 1 };
  const vtt = Buffer.from('WEBVTT\n');
  const counting = ({ result }: { result: Buffer | undefined } = { result: vtt }) => {
    const runs: number[] = [];
    let active = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const convert: WebVttConverter = async (_, track) => {
      runs.push(track ?? -1);
      active += 1;
      most = Math.max(most, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
      return result;
    };
    const releaseAll = async () => {
      while (releases.length > 0) {
        releases.splice(0).forEach((release) => release());
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    return { convert, runs, releaseAll, most: () => most };
  };

  test('requests while a conversion runs share it; a finished one is served from the cache', async () => {
    const { convert, runs, releaseAll } = counting();
    const subtitles = cachedSubtitles(convert, { maxRuns: 2, maxBytes: 1024 });
    const both = Promise.all([subtitles(file, 2), subtitles(file, 2)]);
    await releaseAll();
    expect(await both).toEqual([vtt, vtt]);
    expect(await subtitles(file, 2)).toBe(vtt);
    expect(runs).toEqual([2]);
  });

  test('a file changed since converts again', async () => {
    const { convert, runs, releaseAll } = counting();
    const subtitles = cachedSubtitles(convert, { maxRuns: 2, maxBytes: 1024 });
    const first = subtitles(file, 2);
    await releaseAll();
    await first;
    const changed = subtitles({ ...file, mtimeMs: 2 }, 2);
    await releaseAll();
    await changed;
    expect(runs).toEqual([2, 2]);
  });

  test('at most maxRuns conversions run at once; the rest wait their turn', async () => {
    const { convert, runs, releaseAll, most } = counting();
    const subtitles = cachedSubtitles(convert, { maxRuns: 2, maxBytes: 1024 });
    const all = Promise.all([1, 2, 3, 4, 5].map((track) => subtitles(file, track)));
    await new Promise((resolve) => setImmediate(resolve));
    expect(runs).toHaveLength(2);
    await releaseAll();
    expect(await all).toHaveLength(5);
    expect(runs).toEqual([1, 2, 3, 4, 5]);
    expect(most()).toBe(2);
  });

  test('nothing converted is not cached, and the oldest result leaves the cache past maxBytes', async () => {
    const nothing = counting({ result: undefined });
    const empty = cachedSubtitles(nothing.convert, { maxRuns: 1, maxBytes: 1024 });
    for (const _ of [1, 2]) {
      const run = empty(file, 5);
      await nothing.releaseAll();
      expect(await run).toBeUndefined();
    }
    expect(nothing.runs).toEqual([5, 5]);

    const { convert, runs, releaseAll } = counting();
    const small = cachedSubtitles(convert, { maxRuns: 1, maxBytes: vtt.length * 2 });
    for (const track of [1, 2, 3, 1]) {
      const run = small(file, track);
      await releaseAll();
      await run;
    }
    expect(runs).toEqual([1, 2, 3, 1]);
  });

  test('a result served from the cache counts as newest, so the least recently used one leaves first', async () => {
    const { convert, runs, releaseAll } = counting();
    const small = cachedSubtitles(convert, { maxRuns: 1, maxBytes: vtt.length * 2 });
    for (const track of [1, 2, 1, 3, 1, 2]) {
      const run = small(file, track);
      await releaseAll();
      await run;
    }
    expect(runs).toEqual([1, 2, 3, 2]);
  });
});

test('a served root that is gone: the file is missing, not an error', async () => {
  expect(await servedFile('/gone/library/a.mkv', ['/gone/library'])).toEqual({ kind: 'missing' });
});

describe('CORS', () => {
  test('the web origin is allowed and sees the range headers', async () => {
    const response = await get(claims(), { headers: { Origin: 'http://nas.lan:3000', Range: 'bytes=0-1' } });
    expect(response.headers.get('access-control-allow-origin')).toBe('http://nas.lan:3000');
    expect(response.headers.get('access-control-expose-headers')).toContain('Content-Range');
    expect(response.headers.get('vary')).toBe('Origin');
  });

  test('another origin is not', async () => {
    const response = await get(claims(), { headers: { Origin: 'http://evil.example:8080' } });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('a preflight allows GET, HEAD and the Range header', async () => {
    const response = await fetch(await urlFor(claims()), { method: 'OPTIONS', headers: { Origin: 'http://nas.lan:3000' } });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
    expect(response.headers.get('access-control-allow-headers')).toBe('Range');
    expect(response.headers.get('access-control-allow-origin')).toBe('http://nas.lan:3000');
  });

  test('a subtitle preflight allows GET only', async () => {
    const response = await fetch(await urlFor(claims({ kind: 'subtitle', track: 2 })), { method: 'OPTIONS', headers: { Origin: 'http://nas.lan:3000' } });
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
  });
});

test('health answers 200; another path 404; another method 405', async () => {
  expect((await fetch(`${base}/health`)).status).toBe(200);
  expect((await fetch(`${base}/v1/other/x`)).status).toBe(404);
  expect((await fetch(await urlFor(claims()), { method: 'DELETE' })).status).toBe(405);
});

const audioClaims = (audio = 2) => claims({ audio } as Partial<StreamClaims>);
const remuxUrl = async (at: string) => `${await urlFor(audioClaims())}?${REMUX_START_PARAM}=${at}`;

const isRunning = (pid: number | undefined) => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function untilGone(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
}

describe('a file token with an audio track: the remux route', () => {
  beforeEach(() => {
    remuxes.length = 0;
    remuxStarts.length = 0;
  });

  test('streams the remux as MP4 from ?t=, with no byte ranges', async () => {
    const response = await fetch(await remuxUrl('42.5'), { headers: { Range: 'bytes=0-' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('accept-ranges')).toBeNull();
    expect(response.headers.get('content-range')).toBeNull();
    const reader = response.body!.getReader();
    expect((await reader.read()).value?.length).toBeGreaterThan(0);
    await reader.cancel();
    expect(remuxes.map(({ child: _child, ...call }) => call)).toEqual([{ path: movie, audio: 2, at: 42.5 }]);
  });

  test('without ?t=, or with a start that is no number, it starts at 0', async () => {
    for (const url of [await urlFor(audioClaims()), await remuxUrl('soon')]) {
      const response = await fetch(url);
      await response.body?.cancel();
    }
    expect(remuxes.map(({ at }) => at)).toEqual([0, 0]);
  });

  test('its process ends when the client disconnects, as a seek away does: none is left behind', async () => {
    const aborted = new AbortController();
    const response = await fetch(await remuxUrl('10'), { signal: aborted.signal });
    await response.body!.getReader().read();
    const [{ child }] = remuxes as [Remuxed];
    expect(isRunning(child.pid)).toBe(true);
    aborted.abort();
    await untilGone(child);
    expect(child.signalCode).toBe('SIGKILL');
    expect(isRunning(child.pid)).toBe(false);
  });

  test('HEAD says where the remux at ?t= starts, readable from the web origin, and runs no remux', async () => {
    const response = await fetch(await remuxUrl('42.5'), { method: 'HEAD', headers: { Origin: 'http://nas.lan:3000' } });
    expect(response.status).toBe(200);
    expect(response.headers.get(REMUX_START_HEADER)).toBe('40');
    expect(response.headers.get('access-control-expose-headers')).toContain(REMUX_START_HEADER);
    expect(remuxStarts).toEqual([{ path: movie, at: 42.5 }]);
    expect(remuxes).toEqual([]);
  });

  test('a file whose start cannot be found: 422', async () => {
    expect((await fetch(await remuxUrl(String(NO_KEYFRAME_AFTER + 1)), { method: 'HEAD' })).status).toBe(422);
  });

  test('a start probe ends when the client disconnects', async () => {
    abortedProbes.length = 0;
    const aborted = new AbortController();
    const probe = fetch(await remuxUrl(String(PROBE_HANGS_AT)), { method: 'HEAD', signal: aborted.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(remuxStarts).toHaveLength(1));
    aborted.abort();
    await probe;
    await vi.waitFor(() => expect(abortedProbes).toEqual([PROBE_HANGS_AT]));
  });

  test(`at most ${MAX_REMUX_STREAMS} remuxes run at once; another is told to retry until one ends`, async () => {
    const running = await Promise.all(
      Array.from({ length: MAX_REMUX_STREAMS }, async () => {
        const aborted = new AbortController();
        const response = await fetch(await remuxUrl('0'), { signal: aborted.signal });
        await response.body!.getReader().read();
        return aborted;
      }),
    );
    const refused = await fetch(await remuxUrl('0'));
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('1');
    running[0]!.abort();
    await Promise.race(remuxes.map(({ child }) => untilGone(child)));
    await vi.waitFor(async () => {
      const response = await fetch(await remuxUrl('0'));
      await response.body?.cancel();
      expect(response.status).toBe(200);
    });
    for (const stream of running.slice(1)) stream.abort();
    await Promise.all(remuxes.map(({ child }) => untilGone(child)));
  });

  test(`at most ${MAX_START_PROBES} start probes run at once`, async () => {
    const hanging = Array.from({ length: MAX_START_PROBES }, () => new AbortController());
    const probes = hanging.map(async (aborted) =>
      fetch(await remuxUrl(String(PROBE_HANGS_AT)), { method: 'HEAD', signal: aborted.signal }).catch(() => undefined),
    );
    await vi.waitFor(() => expect(remuxStarts).toHaveLength(MAX_START_PROBES));
    expect((await fetch(await remuxUrl('10'), { method: 'HEAD' })).status).toBe(503);
    for (const aborted of hanging) aborted.abort();
    await Promise.all(probes);
  });

  test('a remux whose ffmpeg cannot start: 500, and the server keeps serving', async () => {
    const response = await fetch(`${await urlFor(audioClaims(AUDIO_WITHOUT_FFMPEG))}?${REMUX_START_PARAM}=0`);
    expect(response.status).toBe(500);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  test('a token without audio plays the plain file as before, whatever ?t= says', async () => {
    const response = await fetch(`${await urlFor(claims())}?${REMUX_START_PARAM}=42`, { headers: { Range: 'bytes=0-9' } });
    expect(response.status).toBe(206);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BYTES.subarray(0, 10));
    expect(remuxes).toEqual([]);
    expect(remuxStarts).toEqual([]);
  });
});

describe.runIf(mediaTools('ffmpeg', 'ffprobe'))('ffmpeg remuxes the video with one audio track', () => {
  const fixture = join(MEDIA, 'subtitles.mkv');

  test('to fragmented MP4 that holds the video and that audio track', async () => {
    const remuxed = join(root, 'remuxed.mp4');
    const ffmpeg = ffmpegRemux().stream(fixture, 1, 0);
    await pipeline(ffmpeg.stdout!, createWriteStream(remuxed));
    const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', remuxed], { encoding: 'utf8' });
    expect(streams.trim().split('\n')).toEqual(['h264,video', 'aac,audio']);
  });

  test('its start is the keyframe at or before the time asked for', async () => {
    const open = new AbortController().signal;
    const start = await ffmpegRemux().startSeconds(fixture, 1.5, open);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(start).toBeLessThanOrEqual(1.5);
    expect(await ffmpegRemux().startSeconds(join(root, 'data/library/empty.mkv'), 0, open)).toBeUndefined();
    expect(await ffmpegRemux().startSeconds(fixture, 1.5, AbortSignal.abort())).toBeUndefined();
  });
});

test("the remux start is the first packet's presentation time in its time base", () => {
  const framemd5 = '#format: frame checksums\n#tb 0: 1/16000\n#media_type 0: video\n#\n0,     240112,     320112,      640,     7785, bf17\n';
  expect(firstPresentationSeconds(framemd5)).toBe(20.007);
  expect(firstPresentationSeconds('#tb 0: 1/1000\n')).toBeUndefined();
});

describe.runIf(mediaTools('ffmpeg'))('ffmpeg turns text subtitles into WebVTT', () => {
  const fixture = join(MEDIA, 'subtitles.mkv');

  test('an embedded SubRip track', async () => {
    expect((await ffmpegWebVtt(fixture, 2))?.toString()).toMatch(/^WEBVTT/);
  });

  test('a sidecar', async () => {
    expect((await ffmpegWebVtt(join(library, 'movies/Film (2020)/Film (2020).en.srt'), undefined))?.toString()).toMatch(/^WEBVTT[\s\S]*Hello/);
  });

  test('an image track or a video stream gives nothing', async () => {
    expect(await ffmpegWebVtt(fixture, 5)).toBeUndefined();
    expect(await ffmpegWebVtt(fixture, 0)).toBeUndefined();
  });
});
