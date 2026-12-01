import { type PlayableSources, type ProbeStream, type ProbeSummary, PROTOCOL_VERSION, type RungHeight, type VideoStream } from '@omnarr/contracts';
import { STREAM_TOKEN_LIFETIME_MS, verifyStreamToken } from '@omnarr/contracts/stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, components } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { PAGE_OF_ROWS } from '../convex/lib/limits';
import { SEASON_1, seedFile, seedShow, seedUnit, settleUnitStates, WEBDL_PATH } from './fakePrepare';
import { asAdmin, seedLibraries, settleSearches, setup, type Backend, type Libraries } from './setup';

const SECRET = 'test-stream-signing-secret-0123456789';
const DURATION_SECONDS = 1000;

const track = (index: number, fields: Partial<ProbeStream> & Pick<ProbeStream, 'kind'>): ProbeStream =>
  ({ index, codec: 'subrip', default: false, forced: false, hearingImpaired: false, format: 'text', ...fields }) as ProbeStream;

const PROBE: ProbeSummary = {
  container: 'matroska',
  durationMs: DURATION_SECONDS * 1000,
  streams: [
    {
      index: 0,
      kind: 'video',
      codec: 'h264',
      default: true,
      forced: false,
      hearingImpaired: false,
      width: 1920,
      height: 1080,
      bitDepth: 8,
      pixFmt: 'yuv420p',
      interlaced: false,
      hdr: 'sdr',
    },
    track(2, { kind: 'subtitle', language: 'en', default: true }),
    track(3, { kind: 'subtitle', language: 'de', forced: true }),
    track(4, { kind: 'subtitle', codec: 'hdmv_pgs_subtitle', format: 'image', language: 'en' }),
    track(5, { kind: 'subtitle', language: 'und', hearingImpaired: true }),
  ],
};
const SIDECAR = `${SEASON_1}/Show - S01E01.fr.srt`;

let t: Backend;
let libraries: Libraries;
let workId: Id<'works'>;
let pilot: Id<'units'>;

async function signedIn(role: 'admin' | 'viewer', username: string) {
  const { userId, sessionId } = await t.run(async (ctx) => {
    const now = Date.now();
    const create = (input: object) => ctx.runMutation(components.betterAuth.adapter.create, { input } as never) as Promise<{ _id: string }>;
    const user = await create({
      model: 'user',
      data: { name: username, email: `${username}@users.invalid`, emailVerified: false, username, role, createdAt: now, updatedAt: now },
    });
    const session = await create({
      model: 'session',
      data: { userId: user._id, token: `token-${username}`, expiresAt: 8.64e15, createdAt: now, updatedAt: now },
    });
    return { userId: user._id, sessionId: session._id };
  });
  return { id: userId, as: t.withIdentity({ subject: userId, sessionId }) };
}

let mara: Awaited<ReturnType<typeof signedIn>>;

beforeEach(async () => {
  vi.stubEnv('STREAM_SIGNING_SECRET', SECRET);
  vi.stubEnv('STREAM_URL', 'https://stream.example.net');
  t = setup();
  libraries = await seedLibraries(t);
  workId = await seedShow(t, libraries);
  pilot = await seedUnit(t, workId, 1, 'Pilot');
  await seedFile(t, {
    unitIds: [pilot],
    probe: PROBE,
    sidecars: [{ path: SIDECAR, language: 'fr', forced: false, sdh: false, format: 'srt' }],
  });
  await settleUnitStates(t);
  mara = await signedIn('viewer', 'mara');
});

afterEach(() => vi.unstubAllEnvs());

const watchRows = () => t.run((ctx) => ctx.db.query('watchStates').collect());

describe('what a Viewer sees', () => {
  test('only Units with a Primary, with no pipeline fields: a Unit downloading or holding only a staged file is absent', async () => {
    const downloading = await seedUnit(t, workId, 2, 'Downloading');
    const staged = await seedUnit(t, workId, 3, 'Staged');
    await seedFile(t, { unitIds: [staged], kind: 'staged', path: `${SEASON_1}/Show - S01E03.mkv`, inode: '2049:103' });
    const nothingYet = await seedShow(t, libraries, { title: 'Nothing Yet', folder: 'Nothing Yet' });
    await seedUnit(t, nothingYet, 1);
    await settleUnitStates(t);
    await t.run((ctx) => ctx.db.patch(downloading, { derivedState: 'downloading' }));

    const unseen = { watched: false, progress: null };
    expect(await mara.as.query(api.api.player.library, { kind: 'series' })).toEqual({
      works: [{ workId, kind: 'series', title: 'Show', year: 2019, seasons: 1, watch: unseen }],
    });
    expect(await mara.as.query(api.api.player.library, { kind: 'movies' })).toEqual({ works: [] });
    expect(await mara.as.query(api.api.player.work, { workId })).toEqual({
      workId,
      kind: 'series',
      title: 'Show',
      year: 2019,
      seasons: 1,
      watch: unseen,
      nextUnitId: pilot,
      nextPlayable: {
        formats: [{ container: 'matroska', heightClass: 1080, bitRateKbps: 12_000, video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' } }],
        rungDue: false,
      },
      units: [
        {
          unitId: pilot,
          kind: 'episode',
          season: 1,
          episode: 1,
          title: 'Pilot',
          durationSeconds: DURATION_SECONDS,
          watch: { watched: false, resumeSeconds: null },
        },
      ],
    });
    expect(await mara.as.query(api.api.player.work, { workId: nothingYet })).toBeNull();
    expect(await mara.as.query(api.api.player.unit, { unitId: downloading })).toBeNull();
    expect(await mara.as.query(api.api.player.unit, { unitId: staged })).toBeNull();
    expect(await mara.as.query(api.api.player.unit, { unitId: pilot })).toMatchObject({ unitId: pilot, work: { workId, title: 'Show' } });
  });

  test('a Unit preparing on its first import, with no Primary yet, is neither on the card nor on the Work page', async () => {
    const importing = await seedUnit(t, workId, 1, 'Importing', 2);
    const { versionIds } = await seedFile(t, { unitIds: [importing], kind: 'staged', path: `${SEASON_1}/Show - S02E01.mkv`, inode: '2049:201' });
    await t.run((ctx) =>
      ctx.db.insert('publications', { unitId: importing, fileVersionId: versionIds[0]!, generation: 0, target: 'jellyfin', state: 'pending' }),
    );
    await settleUnitStates(t);
    expect((await t.run((ctx) => ctx.db.get(importing)))?.derivedState).toBe('preparing');
    await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });

    const watched = { watched: true, progress: null };
    expect((await mara.as.query(api.api.player.library, { kind: 'series' })).works).toMatchObject([{ seasons: 1, watch: watched }]);
    expect(await mara.as.query(api.api.player.work, { workId })).toMatchObject({ seasons: 1, watch: watched, units: [{ unitId: pilot }] });
    expect(await mara.as.query(api.api.player.unit, { unitId: importing })).toBeNull();
  });

  test('a Unit whose Primary is missing from disk is gone from the library', async () => {
    await t.run(async (ctx) => {
      const file = (await ctx.db.query('files').collect())[0]!;
      await ctx.db.patch(file._id, { missingSince: Date.now() });
    });
    await settleUnitStates(t);
    expect(await mara.as.query(api.api.player.library, { kind: 'series' })).toEqual({ works: [] });
    expect(await mara.as.query(api.api.player.unit, { unitId: pilot })).toBeNull();
  });

  test('a caller that is not signed in is refused', async () => {
    await expect(t.query(api.api.player.library, { kind: 'series' })).rejects.toThrow(/unauthorized/);
    await expect(t.mutation(api.api.player.play, { unitId: pilot })).rejects.toThrow(/unauthorized/);
  });
});

describe('play', () => {
  test("signs the file and each text subtitle track for the Viewer, with the file's duration and the resume point", async () => {
    await mara.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds: 120 });
    const result = await mara.as.mutation(api.api.player.play, { unitId: pilot });
    if (!('play' in result)) throw new Error(`refused: ${result.error}`);
    const { sources, subtitles, ...rest } = result.play;
    const fileUrl = sources[0]!.url;
    expect(sources).toEqual([
      {
        fileId: expect.any(String),
        url: fileUrl,
        format: { container: 'matroska', heightClass: 1080, bitRateKbps: 12_000, video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' } },
      },
    ]);
    expect(rest).toEqual({ rungDue: false, linksExpireInMs: STREAM_TOKEN_LIFETIME_MS, durationSeconds: DURATION_SECONDS, resumeSeconds: 120, watched: false });

    const claimsOf = (url: string) => verifyStreamToken(url.split('/').pop()!, SECRET, Date.now());
    expect(fileUrl).toMatch(/^https:\/\/stream\.example\.net\/v1\/file\//);
    expect(await claimsOf(fileUrl)).toMatchObject({ viewerId: mara.id, path: WEBDL_PATH, kind: 'file' });
    expect(subtitles.map(({ url: _url, ...subtitle }) => subtitle)).toEqual([
      { label: 'English', language: 'en', default: true, forced: false },
      { label: 'German forced', language: 'de', default: false, forced: true },
      { label: 'Unknown language SDH', default: false, forced: false },
      { label: 'French', language: 'fr', default: false, forced: false },
    ]);
    expect(await Promise.all(subtitles.map((subtitle) => claimsOf(subtitle.url)))).toEqual([
      expect.objectContaining({ viewerId: mara.id, path: WEBDL_PATH, kind: 'subtitle', track: 2 }),
      expect.objectContaining({ track: 3 }),
      expect.objectContaining({ track: 5 }),
      expect.not.objectContaining({ track: expect.anything() }),
    ]);
    expect(await claimsOf(subtitles[3]!.url)).toMatchObject({ path: SIDECAR, kind: 'subtitle' });
  });

  test('refuses a Unit without a Primary', async () => {
    const wanted = await seedUnit(t, workId, 2);
    expect(await mara.as.mutation(api.api.player.play, { unitId: wanted })).toEqual({ error: 'notPlayable' });
  });

  test('says the stream service is not set up on a proxied install without a stream URL', async () => {
    vi.stubEnv('STREAM_URL', '');
    vi.stubEnv('SITE_URL', 'https://omnarr.example.net');
    expect(await mara.as.mutation(api.api.player.play, { unitId: pilot })).toEqual({ error: 'streamNotSetUp' });
  });
});

describe('the heights a Unit plays at', () => {
  const UHD_PATH = `${SEASON_1}/Show - S01E02 - Second.mkv`;
  const ladderPath = (height: RungHeight) => `/data/ladder/series/Show/Season 01/Show - S01E02 - Second - ${height}p.mp4`;
  const videoOf = (width: number, height: number, codec: string, hdr: VideoStream['hdr'], bitDepth: VideoStream['bitDepth']): VideoStream => ({
    index: 0,
    kind: 'video',
    codec,
    default: true,
    forced: false,
    hearingImpaired: false,
    width,
    height,
    bitDepth,
    pixFmt: 'yuv420p',
    interlaced: false,
    hdr,
  });
  const UHD_PROBE: ProbeSummary = {
    container: 'matroska',
    durationMs: DURATION_SECONDS * 1000,
    bitRateKbps: 40_000,
    streams: [videoOf(3840, 1600, 'hevc', 'hdr10', 10), track(2, { kind: 'subtitle', language: 'en', default: true })],
  };
  const RUNG_FRAMES: Record<RungHeight, [number, number]> = { 1080: [1920, 800], 720: [1280, 536], 480: [854, 356] };
  const rungProbe = (height: RungHeight): ProbeSummary => ({
    container: 'mp4',
    durationMs: DURATION_SECONDS * 1000,
    streams: [videoOf(...RUNG_FRAMES[height], 'h264', 'sdr', 8)],
  });

  let second: Id<'units'>;
  let primary: Id<'files'>;

  beforeEach(async () => {
    second = await seedUnit(t, workId, 2, 'Second');
    ({ fileId: primary } = await seedFile(t, { unitIds: [second], path: UHD_PATH, inode: '2049:200', probe: UHD_PROBE }));
    await settleUnitStates(t);
  });

  const seedRung = (height: RungHeight, madeFrom = primary) =>
    t.run(async (ctx) => {
      const unit = (await ctx.db.get(second))!;
      const library = (await ctx.db.get((await ctx.db.get(unit.workId))!.libraryId))!;
      const fileId = await ctx.db.insert('files', {
        path: ladderPath(height),
        sizeBytes: 450_000_000,
        inode: `2049:${height}`,
        probe: rungProbe(height),
        origin: 'prepared',
        role: 'rendition',
      });
      await ctx.db.insert('fileVersions', {
        unitId: second,
        fileId,
        kind: 'rung',
        height,
        primaryFileId: madeFrom,
        playbackProfileId: library.playbackProfileId,
        fits: false,
      });
      return fileId;
    });

  const queueRung = (height: RungHeight) =>
    t.run(async (ctx) => {
      const jobId = await ctx.db.insert('jobs', {
        class: 'rung',
        status: 'queued',
        attempt: 0,
        maxAttempts: 2,
        leaseEpoch: 0,
        idempotencyKey: `${primary}:rung:${height}`,
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });
      const unit = (await ctx.db.get(second))!;
      const library = (await ctx.db.get((await ctx.db.get(unit.workId))!.libraryId))!;
      await ctx.db.insert('renditions', {
        sourceFileId: primary,
        jobId,
        playbackProfileId: library.playbackProfileId,
        steps: [],
        reason: 'import',
        state: 'pending',
        rungHeight: height,
      });
      return jobId;
    });

  async function played() {
    const result = await mara.as.mutation(api.api.player.play, { unitId: second });
    if (!('play' in result)) throw new Error(`refused: ${result.error}`);
    return result.play;
  }

  const claimsOf = (url: string) => verifyStreamToken(url.split('/').pop()!, SECRET, Date.now());

  test('the Primary comes first, then each ready Rung tallest first, each signed for its own file', async () => {
    await seedRung(720);
    await seedRung(1080);
    const { sources } = await played();
    expect(sources.map(({ format }) => [format?.heightClass, format?.video.codec, format?.bitRateKbps])).toEqual([
      [2160, 'hevc', 40_000],
      [1080, 'h264', 3600],
      [720, 'h264', 3600],
    ]);
    expect(await Promise.all(sources.map(async ({ url }) => (await claimsOf(url))?.path))).toEqual([UHD_PATH, ladderPath(1080), ladderPath(720)]);
  });

  test('each source names its file, the same on every link, so the Player knows a file that failed after a renewal', async () => {
    await seedRung(720);
    const first = await played();
    const renewed = await played();
    expect(new Set(first.sources.map(({ fileId }) => fileId)).size).toBe(2);
    expect(renewed.sources.map(({ fileId }) => fileId)).toEqual(first.sources.map(({ fileId }) => fileId));
  });

  test("subtitles come from the Primary's tracks, whichever height plays", async () => {
    await seedRung(1080);
    const { subtitles } = await played();
    expect(await Promise.all(subtitles.map(async ({ url }) => await claimsOf(url)))).toEqual([expect.objectContaining({ path: UHD_PATH, track: 2 })]);
  });

  test("a Rung of an earlier Primary, or one gone from disk, isn't offered", async () => {
    const { fileId: earlier } = await seedFile(t, { unitIds: [second], path: `${SEASON_1}/old.mkv`, inode: '2049:300', kind: 'original' });
    await seedRung(1080, earlier);
    const gone = await seedRung(720);
    await t.run((ctx) => ctx.db.patch(gone, { missingSince: Date.now() }));
    expect((await played()).sources.map(({ format }) => format?.heightClass)).toEqual([2160]);
  });

  test('a Rung is due while one is queued for the Primary, and no longer once its job is cancelled', async () => {
    const jobId = await queueRung(1080);
    expect((await played()).rungDue).toBe(true);
    expect((await mara.as.query(api.api.player.unit, { unitId: second }))?.playable.rungDue).toBe(true);
    await t.run((ctx) => ctx.db.patch(jobId, { cancelRequested: true }));
    expect((await played()).rungDue).toBe(false);
  });

  test("the Unit page and the Work page's next Unit carry the ready formats, so the page can tell what this device plays", async () => {
    await seedRung(720);
    await queueRung(1080);
    const heightsOf = (playable: PlayableSources | undefined) =>
      playable && { heights: playable.formats.map((format) => format?.heightClass), rungDue: playable.rungDue };
    expect(heightsOf((await mara.as.query(api.api.player.unit, { unitId: second }))?.playable)).toEqual({ heights: [2160, 720], rungDue: true });
    await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });
    expect(heightsOf((await mara.as.query(api.api.player.work, { workId }))?.nextPlayable)).toEqual({ heights: [2160, 720], rungDue: true });
  });
});

describe('Watch state', () => {
  const save = (seconds: number) => mara.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds });

  test('resume is offered only between 5% and 90% of the duration', async () => {
    expect(await save(49.9)).toEqual({ watched: false, resumeSeconds: null });
    expect(await save(50)).toEqual({ watched: false, resumeSeconds: 50 });
    expect(await save(900)).toEqual({ watched: false, resumeSeconds: 900 });
    expect((await mara.as.query(api.api.player.unit, { unitId: pilot }))!.watch).toEqual({ watched: false, resumeSeconds: 900 });
  });

  test('past 90% the Unit is watched and its position cleared', async () => {
    await save(400);
    expect(await save(900.1)).toEqual({ watched: true, resumeSeconds: null });
    expect(await watchRows()).toMatchObject([{ viewerId: mara.id, unitId: pilot, positionSeconds: 0, watched: true }]);
  });

  test('a rewatch keeps the watched mark and offers its own resume point', async () => {
    await save(950);
    expect(await save(300)).toEqual({ watched: true, resumeSeconds: 300 });
  });

  test('by hand: watched clears the position, unwatched clears the mark and the position', async () => {
    await save(400);
    expect(await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true })).toEqual({ watched: true, resumeSeconds: null });
    await save(400);
    expect(await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: false })).toEqual({ watched: false, resumeSeconds: null });
    expect(await watchRows()).toMatchObject([{ positionSeconds: 0, watched: false }]);
  });

  test('without a known duration, nothing is watched on its own and any position resumes', async () => {
    await t.run(async (ctx) => {
      const file = (await ctx.db.query('files').collect())[0]!;
      await ctx.db.patch(file._id, { probe: { ...PROBE, durationMs: undefined } });
    });
    expect(await save(5000)).toEqual({ watched: false, resumeSeconds: 5000 });
  });

  test("each Viewer's Watch state is its own, and the Admin has one too", async () => {
    const admin = await signedIn('admin', 'leon');
    await save(400);
    expect((await admin.as.query(api.api.player.unit, { unitId: pilot }))!.watch).toEqual({ watched: false, resumeSeconds: null });
    await admin.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });
    expect((await mara.as.query(api.api.player.unit, { unitId: pilot }))!.watch).toEqual({ watched: false, resumeSeconds: 400 });
  });

  test('a Unit without a Primary, or gone, is refused, and nothing is written', async () => {
    const wanted = await seedUnit(t, workId, 2);
    const gone = await seedUnit(t, workId, 9);
    await t.run((ctx) => ctx.db.delete(gone));
    for (const unitId of [wanted, gone]) {
      expect(await mara.as.mutation(api.api.player.savePosition, { unitId, seconds: 10 })).toEqual({ error: 'notPlayable' });
      expect(await mara.as.mutation(api.api.player.setWatched, { unitId, watched: true })).toEqual({ error: 'notPlayable' });
    }
    expect(await watchRows()).toEqual([]);
  });
});

describe("a Work's next episode and progress", () => {
  let second: Id<'units'>;
  let third: Id<'units'>;

  beforeEach(async () => {
    second = await seedUnit(t, workId, 2, 'Second');
    third = await seedUnit(t, workId, 1, 'Next season', 2);
    await seedFile(t, { unitIds: [second], probe: PROBE, path: `${SEASON_1}/Show - S01E02.mkv`, inode: '2049:102' });
    await seedFile(t, { unitIds: [third], probe: PROBE, path: `${SEASON_1}/Show - S02E01.mkv`, inode: '2049:201' });
    await settleUnitStates(t);
  });

  const save = (unitId: Id<'units'>, seconds: number) => mara.as.mutation(api.api.player.savePosition, { unitId, seconds });
  const markWatched = (unitId: Id<'units'>) => mara.as.mutation(api.api.player.setWatched, { unitId, watched: true });
  const touchedAt = (unitId: Id<'units'>, updatedAt: number) =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query('watchStates').collect()).find((state) => state.unitId === unitId)!;
      await ctx.db.patch(row._id, { updatedAt });
    });
  const work = async () => (await mara.as.query(api.api.player.work, { workId }))!;
  const card = async () => (await mara.as.query(api.api.player.library, { kind: 'series' })).works[0]!;

  test('counts the seasons that hold a playable episode', async () => {
    await seedUnit(t, workId, 1, 'Not here yet', 3);
    expect(await card()).toMatchObject({ kind: 'series', seasons: 2 });
  });

  test('resumes the partway episode watched most recently, with its progress on the card', async () => {
    await save(pilot, 200);
    await save(third, 500);
    await touchedAt(pilot, 2000);
    await touchedAt(third, 1000);
    expect((await work()).nextUnitId).toBe(pilot);
    expect((await card()).watch).toEqual({ watched: false, progress: 0.2 });
  });

  test('with nothing partway, plays the first unwatched episode in order', async () => {
    await markWatched(pilot);
    expect((await work()).nextUnitId).toBe(second);
    expect((await card()).watch).toEqual({ watched: false, progress: null });
  });

  test('with every episode watched, plays the first from the start and the card is watched', async () => {
    for (const unitId of [pilot, second, third]) await markWatched(unitId);
    expect((await work()).nextUnitId).toBe(pilot);
    expect((await card()).watch).toEqual({ watched: true, progress: null });
  });

  test("a movie's card carries its runtime, not seasons", async () => {
    const movieId = await seedShow(t, libraries, { libraryId: libraries.movies, kind: 'movie', title: 'Film', folder: 'Film (2020)' });
    const movie = await t.run((ctx) => ctx.db.insert('units', { workId: movieId, kind: 'movie', monitored: true, derivedState: 'wanted' }));
    await seedFile(t, { unitIds: [movie], probe: PROBE, path: '/data/library/movies/Film (2020)/Film.mkv', inode: '2049:300' });
    await settleUnitStates(t);
    expect(await mara.as.query(api.api.player.library, { kind: 'movies' })).toEqual({
      works: [{ workId: movieId, kind: 'movie', title: 'Film', year: 2019, durationSeconds: DURATION_SECONDS, watch: { watched: false, progress: null } }],
    });
  });
});

describe('cleanup', () => {
  test("a removed Viewer's rows go, in pages, and no one else's", async () => {
    const kim = await signedIn('viewer', 'kim');
    await kim.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds: 100 });
    await t.run(async (ctx) => {
      for (let episode = 2; episode <= PAGE_OF_ROWS + 2; episode++) {
        const unitId = await ctx.db.insert('units', { workId, kind: 'episode', tmdbSeason: 1, tmdbEpisode: episode, monitored: true, derivedState: 'wanted' });
        await ctx.db.insert('watchStates', { viewerId: mara.id, unitId, positionSeconds: 0, watched: true, updatedAt: 0 });
      }
    });
    const admin = await asAdmin(t);
    expect(await admin.mutation(api.api.viewers.remove, { id: mara.id })).toEqual({ ok: true });
    await settleSearches(t);
    expect((await watchRows()).map((row) => row.viewerId)).toEqual([kim.id]);
  });

  test("a deleted Unit's rows go with it, in pages", async () => {
    await t.run(async (ctx) => {
      for (let viewer = 0; viewer < PAGE_OF_ROWS + 2; viewer++)
        await ctx.db.insert('watchStates', { viewerId: `viewer-${viewer}`, unitId: pilot, positionSeconds: 100, watched: false, updatedAt: 0 });
    });
    const admin = await asAdmin(t);
    await admin.mutation(api.api.library.deleteWork, { workId, deleteFiles: false });
    await settleSearches(t);
    expect(await t.run((ctx) => ctx.db.get(pilot))).toBeNull();
    expect(await watchRows()).toEqual([]);
  });
});
