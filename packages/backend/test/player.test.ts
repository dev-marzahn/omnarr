import {
  HOME_ROW_CARDS,
  type PlayableSources,
  type AudioStream,
  type Marker,
  type ProbeStream,
  type ProbeSummary,
  PROTOCOL_VERSION,
  type RungHeight,
  type VideoStream,
} from '@omnarr/contracts';
import { STREAM_TOKEN_LIFETIME_MS, verifyStreamToken } from '@omnarr/contracts/stream';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api } from '../convex/_generated/api';
import type { Doc, Id } from '../convex/_generated/dataModel';
import { PAGE_OF_ROWS } from '../convex/lib/limits';
import { primaryFileOf } from '../convex/library/primary';
import { creditsFound } from '../convex/player/watch';
import { SEASON_1, seedFile, seedShow, seedUnit, settleUnitStates, WEBDL_PATH } from './fakePrepare';
import { asAdmin, seedLibraries, settleSearches, setup, signedIn, type Backend, type Libraries } from './setup';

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
  mara = await signedIn(t, 'viewer', 'mara');
});

afterEach(() => vi.unstubAllEnvs());

const watchRows = () => t.run((ctx) => ctx.db.query('watchStates').collect());

const DAY_MS = 86_400_000;
const startOfToday = () => Math.floor(Date.now() / DAY_MS) * DAY_MS;
const patchUnit = (unitId: Id<'units'>, fields: Partial<Doc<'units'>>) => t.run((ctx) => ctx.db.patch(unitId, fields));
const stateOf = async (unitId: Id<'units'>) => (await mara.as.query(api.api.player.unit, { unitId }))?.state ?? null;

async function preparingFirstImport(season: number, episode: number): Promise<Id<'units'>> {
  const unitId = await seedUnit(t, workId, episode, 'First import', season);
  const path = `${SEASON_1}/Show - S0${season}E0${episode}.mkv`;
  const { fileId } = await seedFile(t, { unitIds: [unitId], kind: 'staged', path, inode: `2049:${season}0${episode}` });
  await t.run(async (ctx) => {
    const library = (await ctx.db.query('libraries').first())!;
    const jobId = await ctx.db.insert('jobs', {
      class: 'prepare',
      status: 'queued',
      attempt: 0,
      maxAttempts: 2,
      leaseEpoch: 0,
      idempotencyKey: `preparing:${fileId}`,
      protocolVersion: 6,
      cancelRequested: false,
    });
    await ctx.db.insert('renditions', {
      sourceFileId: fileId,
      jobId,
      playbackProfileId: library.playbackProfileId,
      steps: ['video'],
      reason: 'import',
      state: 'pending',
    });
  });
  return unitId;
}

describe('the Viewer Unit states', () => {
  test('a Unit with a Primary is playable, and one whose first file is being prepared is preparing', async () => {
    const preparing = await preparingFirstImport(2, 1);
    await settleUnitStates(t);
    expect((await t.run((ctx) => ctx.db.get(preparing)))?.derivedState).toBe('preparing');
    expect(await stateOf(pilot)).toEqual({ name: 'playable' });
    expect(await stateOf(preparing)).toEqual({ name: 'preparing' });
  });

  test('a Unit whose Primary file is gone is not playable and carries no sources, before its stored state catches up', async () => {
    await t.run(async (ctx) => {
      const versions = await ctx.db
        .query('fileVersions')
        .withIndex('by_unit', (q) => q.eq('unitId', pilot))
        .collect();
      await Promise.all(versions.map(({ fileId }) => ctx.db.patch(fileId, { missingSince: Date.now() })));
    });
    expect((await t.run((ctx) => ctx.db.get(pilot)))?.derivedState).toBe('notInTargetFormat');
    const unit = await mara.as.query(api.api.player.unit, { unitId: pilot });
    expect(unit?.state).toEqual({ name: 'comingSoon' });
    expect(unit).not.toHaveProperty('playable');
    expect(await mara.as.query(api.api.player.work, { workId })).not.toHaveProperty('nextPlayable');
  });

  test('only a playable Unit carries its play sources, on its own page and as the next Unit of its Work', async () => {
    const preparing = await preparingFirstImport(2, 1);
    await settleUnitStates(t);
    const sources = { formats: [expect.objectContaining({ heightClass: 1080 })], rungDue: false };
    expect((await mara.as.query(api.api.player.unit, { unitId: pilot }))?.playable).toEqual(sources);
    expect(await mara.as.query(api.api.player.unit, { unitId: preparing })).not.toHaveProperty('playable');
    expect(await mara.as.query(api.api.player.work, { workId })).toMatchObject({ nextUnitId: pilot, nextPlayable: sources });

    await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });
    const work = await mara.as.query(api.api.player.work, { workId });
    expect(work).toMatchObject({ nextUnitId: preparing });
    expect(work).not.toHaveProperty('nextPlayable');
  });

  test('an unmonitored Unit whose first file is being prepared is preparing, aired or not', async () => {
    const aired = await preparingFirstImport(2, 1);
    const upcoming = await preparingFirstImport(2, 2);
    await patchUnit(aired, { monitored: false });
    await patchUnit(upcoming, { monitored: false, airDateUtc: startOfToday() + 3 * DAY_MS });
    await settleUnitStates(t);
    expect((await t.run((ctx) => ctx.db.get(aired)))?.derivedState).toBe('notMonitored');
    expect(await stateOf(aired)).toEqual({ name: 'preparing' });
    expect(await stateOf(upcoming)).toEqual({ name: 'preparing' });
  });

  test('an aired, monitored Unit with no Primary is coming soon, whatever the pipeline is doing with it', async () => {
    const unitId = await seedUnit(t, workId, 2);
    await settleUnitStates(t);
    expect(await stateOf(unitId)).toEqual({ name: 'comingSoon' });
    for (const derivedState of ['searching', 'grabbed', 'downloading', 'repairUnpack', 'importing'] as const) {
      await patchUnit(unitId, { derivedState });
      expect(await stateOf(unitId)).toEqual({ name: 'comingSoon' });
    }
  });

  test('a failed grab reads coming soon', async () => {
    const unitId = await seedUnit(t, workId, 2);
    await t.run((ctx) =>
      ctx.db.insert('issues', { scope: 'unit', unitId, failureCode: 'missingArticles', class: 'badRelease', state: 'open', fixActions: [] }),
    );
    await settleUnitStates(t);
    expect((await t.run((ctx) => ctx.db.get(unitId)))?.derivedState).toBe('failed');
    expect(await stateOf(unitId)).toEqual({ name: 'comingSoon' });
  });

  test('a Unit not aired yet airs on its calendar date, and one with no date has none, monitored or not', async () => {
    const airs = await seedUnit(t, workId, 2);
    const undated = await seedUnit(t, workId, 3);
    await patchUnit(airs, { airDateUtc: startOfToday() + 3 * DAY_MS, monitored: false });
    await patchUnit(undated, { airDateUtc: undefined });
    await settleUnitStates(t);
    const airDate = new Date(startOfToday() + 3 * DAY_MS).toISOString().slice(0, 10);
    expect(await stateOf(airs)).toEqual({ name: 'airs', airDate });
    expect(await stateOf(undated)).toEqual({ name: 'noAirDate' });
    await patchUnit(airs, { monitored: true });
    expect(await stateOf(airs)).toEqual({ name: 'airs', airDate });
  });

  test('an episode airing today reads coming soon from the start of its date', async () => {
    const today = await seedUnit(t, workId, 2);
    await patchUnit(today, { airDateUtc: startOfToday() });
    await settleUnitStates(t);
    expect(await stateOf(today)).toEqual({ name: 'comingSoon' });
  });

  test('an aired, unmonitored Unit with no Primary is hidden everywhere; with a Primary it plays', async () => {
    const hidden = await seedUnit(t, workId, 2);
    await patchUnit(hidden, { monitored: false });
    await patchUnit(pilot, { monitored: false });
    await settleUnitStates(t);
    expect(await mara.as.query(api.api.player.unit, { unitId: hidden })).toBeNull();
    expect((await mara.as.query(api.api.player.work, { workId }))?.units.map((unit) => unit.unitId)).toEqual([pilot]);
    expect(await stateOf(pilot)).toEqual({ name: 'playable' });
  });

  test('a Unit whose Primary is missing from disk takes its state and keeps its Watch state', async () => {
    await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });
    await t.run(async (ctx) => {
      const file = (await ctx.db.query('files').collect())[0]!;
      await ctx.db.patch(file._id, { missingSince: Date.now() });
    });
    await settleUnitStates(t);
    expect(await mara.as.query(api.api.player.unit, { unitId: pilot })).toMatchObject({
      state: { name: 'comingSoon' },
      watch: { watched: true, resumeSeconds: null },
      durationSeconds: null,
    });
    expect(await mara.as.mutation(api.api.player.play, { unitId: pilot })).toEqual({ error: 'notPlayable' });
  });

  test('specials sit after the last season', async () => {
    const special = await seedUnit(t, workId, 1, 'Special', 0);
    const second = await seedUnit(t, workId, 1, 'Second season', 2);
    await settleUnitStates(t);
    expect((await mara.as.query(api.api.player.work, { workId }))?.units.map((unit) => unit.unitId)).toEqual([pilot, second, special]);
  });
});

describe('what a Viewer sees', () => {
  test('a Work with nothing playable shows in its library and on its title page, and offers nothing to play', async () => {
    const nothingYet = await seedShow(t, libraries, { title: 'Nothing Yet', folder: 'Nothing Yet' });
    const comingSoon = await seedUnit(t, nothingYet, 1, 'Pilot');
    await settleUnitStates(t);

    const unseen = { watched: false, progress: null };
    expect(await mara.as.query(api.api.player.library, { kind: 'series' })).toEqual({
      works: [
        { workId: nothingYet, kind: 'series', title: 'Nothing Yet', year: 2019, seasons: 1, watch: unseen, state: { name: 'comingSoon' } },
        { workId, kind: 'series', title: 'Show', year: 2019, seasons: 1, watch: unseen, state: { name: 'playable' } },
      ],
    });
    expect(await mara.as.query(api.api.player.work, { workId: nothingYet })).toEqual({
      workId: nothingYet,
      kind: 'series',
      title: 'Nothing Yet',
      year: 2019,
      seasons: 1,
      watch: unseen,
      state: { name: 'comingSoon' },
      nextUnitId: comingSoon,
      details: { genres: [], cast: [], crew: [] },
      units: [
        {
          unitId: comingSoon,
          kind: 'episode',
          season: 1,
          episode: 1,
          title: 'Pilot',
          airDate: '2019-01-01',
          durationSeconds: null,
          watch: { watched: false, resumeSeconds: null },
          state: { name: 'comingSoon' },
        },
      ],
    });
    expect(await mara.as.query(api.api.player.unit, { unitId: comingSoon })).not.toHaveProperty('playable');
    expect(await mara.as.mutation(api.api.player.play, { unitId: comingSoon })).toEqual({ error: 'notPlayable' });
  });

  test('a series with no shown Unit has no episodes yet, and still shows', async () => {
    const empty = await seedShow(t, libraries, { title: 'Empty', folder: 'Empty' });
    await t.run((ctx) =>
      ctx.db.insert('units', { workId: empty, kind: 'episode', tmdbSeason: 1, tmdbEpisode: 1, airDateUtc: 0, monitored: false, derivedState: 'notMonitored' }),
    );
    expect((await mara.as.query(api.api.player.library, { kind: 'series' })).works[0]).toMatchObject({
      workId: empty,
      seasons: 0,
      state: { name: 'nothingYet' },
    });
    expect(await mara.as.query(api.api.player.work, { workId: empty })).toMatchObject({ units: [], state: { name: 'nothingYet' } });
    expect(await mara.as.query(api.api.player.work, { workId: empty })).not.toHaveProperty('nextUnitId');
  });

  test('a Work card is watched only when it has something playable and all of it is watched', async () => {
    const preparing = await preparingFirstImport(2, 1);
    await settleUnitStates(t);
    await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });
    const watched = { watched: true, progress: null };
    expect((await mara.as.query(api.api.player.library, { kind: 'series' })).works).toMatchObject([{ seasons: 2, watch: watched }]);
    expect(await mara.as.query(api.api.player.work, { workId })).toMatchObject({ watch: watched, units: [{ unitId: pilot }, { unitId: preparing }] });
  });

  test("a title page and an episode page carry the Work's details", async () => {
    const details = {
      genres: ['Drama'],
      runtimeMin: 45,
      cast: [{ name: 'Mara Quill', character: 'Edith Marsh' }],
      crew: [{ job: 'creator' as const, name: 'Ivo Brennan' }],
    };
    await t.run((ctx) => ctx.db.insert('workMetadata', { workId, buildState: 'ready', mappingNotes: [], projectionVersion: 0, nextSyncAt: 0, details }));
    expect((await mara.as.query(api.api.player.work, { workId }))!.details).toEqual(details);
    expect((await mara.as.query(api.api.player.unit, { unitId: pilot }))!.details).toEqual(details);
  });

  test('each episode carries its air date, and one with none carries no date', async () => {
    const undated = await seedUnit(t, workId, 2);
    await patchUnit(undated, { airDateUtc: undefined });
    await settleUnitStates(t);
    const { units } = (await mara.as.query(api.api.player.work, { workId }))!;
    expect(units.find((unit) => unit.unitId === pilot)!.airDate).toBe('2019-01-01');
    expect(units.find((unit) => unit.unitId === undated)).not.toHaveProperty('airDate');
  });

  test('a series TMDB calls ended or canceled ends in the year of its last air date, even an episode the Viewer is not shown; one still running has no end', async () => {
    const finale = await seedUnit(t, workId, 1, 'Finale', 3);
    await patchUnit(finale, { airDateUtc: Date.UTC(2022, 4, 1), monitored: false });
    const meta = await t.run((ctx) =>
      ctx.db.insert('workMetadata', { workId, buildState: 'ready', mappingNotes: [], projectionVersion: 0, nextSyncAt: 0, tmdbStatus: 'Returning Series' }),
    );
    const endYear = async () => (await mara.as.query(api.api.player.work, { workId }))!;
    expect(await endYear()).not.toHaveProperty('endYear');
    for (const tmdbStatus of ['Ended', 'Canceled']) {
      await t.run((ctx) => ctx.db.patch(meta, { tmdbStatus }));
      expect(await endYear()).toMatchObject({ endYear: 2022 });
    }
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
    expect(rest).toEqual({
      rungDue: false,
      audio: [],
      preferences: { audioLanguages: [], subtitleLanguages: [], showSubtitles: 'whenAudioUnlisted' },
      linksExpireInMs: STREAM_TOKEN_LIFETIME_MS,
      durationSeconds: DURATION_SECONDS,
      markers: {},
      resumeSeconds: 120,
      watched: false,
    });

    const claimsOf = (url: string) => verifyStreamToken(url.split('/').pop()!, SECRET, Date.now());
    expect(fileUrl).toMatch(/^https:\/\/stream\.example\.net\/v1\/file\//);
    expect(await claimsOf(fileUrl)).toMatchObject({ viewerId: mara.id, path: WEBDL_PATH, kind: 'file' });
    expect(subtitles.map(({ url: _url, ...subtitle }) => subtitle)).toEqual([
      { label: 'English', language: 'en', default: true, forced: false, hearingImpaired: false },
      { label: 'German forced', language: 'de', default: false, forced: true, hearingImpaired: false },
      { label: 'Unknown language SDH', default: false, forced: false, hearingImpaired: true },
      { label: 'French', language: 'fr', default: false, forced: false, hearingImpaired: false },
    ]);
    expect(await Promise.all(subtitles.map((subtitle) => claimsOf(subtitle.url)))).toEqual([
      expect.objectContaining({ viewerId: mara.id, path: WEBDL_PATH, kind: 'subtitle', track: 2 }),
      expect.objectContaining({ track: 3 }),
      expect.objectContaining({ track: 5 }),
      expect.not.objectContaining({ track: expect.anything() }),
    ]);
    expect(await claimsOf(subtitles[3]!.url)).toMatchObject({ path: SIDECAR, kind: 'subtitle' });
  });

  test("lists the file's audio tracks, each signed for a remux, and marks the one the plain file plays", async () => {
    const stereo = (index: number, fields: Partial<AudioStream>): AudioStream => ({
      index,
      kind: 'audio',
      codec: 'aac',
      channels: 2,
      default: false,
      forced: false,
      hearingImpaired: false,
      ...fields,
    });
    await t.run(async (ctx) => {
      const file = (await ctx.db.query('files').collect())[0]!;
      const audio = [
        stereo(1, { language: 'en', title: 'Commentary' }),
        stereo(6, { language: 'ja', channels: 6, default: true }),
        stereo(7, { language: 'und' }),
      ];
      await ctx.db.patch(file._id, { probe: { ...PROBE, streams: [...PROBE.streams, ...audio] } });
    });
    const result = await mara.as.mutation(api.api.player.play, { unitId: pilot });
    if (!('play' in result)) throw new Error(`refused: ${result.error}`);
    const { audio } = result.play;
    expect(audio.map(({ remuxUrl: _url, ...track }) => track)).toEqual([
      { language: 'en', title: 'Commentary', channels: 2, default: false, inPlainFile: false },
      { language: 'ja', channels: 6, default: true, inPlainFile: true },
      { channels: 2, default: false, inPlainFile: false },
    ]);
    const claimsOf = (url: string) => verifyStreamToken(url.split('/').pop()!, SECRET, Date.now());
    expect(await Promise.all(audio.map(({ remuxUrl }) => claimsOf(remuxUrl)))).toEqual([
      expect.objectContaining({ viewerId: mara.id, path: WEBDL_PATH, kind: 'file', audio: 1 }),
      expect.objectContaining({ audio: 6 }),
      expect.objectContaining({ audio: 7 }),
    ]);
  });

  test('every episode a file holds gets its intro, and only the last one its credits, streamed or downloaded', async () => {
    const intro = { startSeconds: 30, endSeconds: 90, source: 'fingerprint' as const };
    const credits = { startSeconds: 940, endSeconds: 990, source: 'chapters' as const };
    const second = await seedUnit(t, workId, 2);
    const third = await seedUnit(t, workId, 3);
    const { fileId } = await seedFile(t, { unitIds: [second, third], probe: PROBE, path: `${SEASON_1}/Show - S01E02-E03.mkv`, inode: '2049:203' });
    await t.run((ctx) => ctx.db.patch(fileId, { markers: { intro, credits } }));

    const markersIn = async (unitId: Id<'units'>) => {
      const played = await mara.as.mutation(api.api.player.play, { unitId });
      const offline = await mara.as.mutation(api.api.player.offlineLinks, { unitId });
      if (!('play' in played) || !('links' in offline)) throw new Error('refused');
      return { streamed: played.play.markers, downloaded: offline.links.markers };
    };
    expect(await markersIn(second)).toEqual({ streamed: { intro }, downloaded: { intro } });
    expect(await markersIn(third)).toEqual({ streamed: { intro, credits }, downloaded: { intro, credits } });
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

describe('links for an offline copy', () => {
  const everPlayed = () => t.run(async (ctx) => (await ctx.db.query('files').first())!.everPlayed);

  test('asking for them leaves the file unplayed, so an upgrade may still delete it; playing marks it', async () => {
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query('files').first())!._id, { everPlayed: false }));
    expect(await mara.as.mutation(api.api.player.offlineLinks, { unitId: pilot })).toHaveProperty('links');
    expect(await everPlayed()).toBe(false);
    await mara.as.mutation(api.api.player.play, { unitId: pilot });
    expect(await everPlayed()).toBe(true);
  });

  test('they name the same files and subtitles as playing does, with each size', async () => {
    const [offline, played] = [
      await mara.as.mutation(api.api.player.offlineLinks, { unitId: pilot }),
      await mara.as.mutation(api.api.player.play, { unitId: pilot }),
    ];
    if (!('links' in offline) || !('play' in played)) throw new Error('refused');
    const file = await t.run(async (ctx) => (await ctx.db.query('files').first())!);
    const [source] = offline.links.sources;
    expect(source).toMatchObject({ fileId: played.play.sources[0]!.fileId, format: played.play.sources[0]!.format, sizeBytes: file.sizeBytes, audio: [] });
    expect(await verifyStreamToken(source!.url.split('/').pop()!, SECRET, Date.now())).toMatchObject({ viewerId: mara.id, path: WEBDL_PATH, kind: 'file' });
    expect(offline.links.subtitles.map(({ label }) => label)).toEqual(played.play.subtitles.map(({ label }) => label));
  });

  test('a Unit without a Primary, and a caller that is not signed in, are refused', async () => {
    const wanted = await seedUnit(t, workId, 2);
    expect(await mara.as.mutation(api.api.player.offlineLinks, { unitId: wanted })).toEqual({ error: 'notPlayable' });
    await expect(t.mutation(api.api.player.offlineLinks, { unitId: pilot })).rejects.toThrow(/unauthorized/);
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
    expect((await mara.as.query(api.api.player.unit, { unitId: second }))?.playable?.rungDue).toBe(true);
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

  test("changing the library's ticked Platforms does not change what player.play offers", async () => {
    await seedRung(1080);
    await seedRung(720);
    const before = await played();
    await t.run(async (ctx) => {
      const library = (await ctx.db.get((await ctx.db.get(workId))!.libraryId))!;
      await ctx.db.patch(library.playbackProfileId, { devices: ['safari'] });
    });
    const afterSafari = await played();
    await t.run(async (ctx) => {
      const library = (await ctx.db.get((await ctx.db.get(workId))!.libraryId))!;
      await ctx.db.patch(library.playbackProfileId, { devices: ['androidTv', 'fireTv'] });
    });
    const afterTv = await played();
    const shape = (play: Awaited<ReturnType<typeof played>>) => ({
      sources: play.sources.map(({ fileId, format }) => ({ fileId, format })),
      rungDue: play.rungDue,
    });
    expect(shape(afterSafari)).toEqual(shape(before));
    expect(shape(afterTv)).toEqual(shape(before));
  });
});

const creditsFrom = (startSeconds: number): Marker => ({ startSeconds, endSeconds: startSeconds + 40, source: 'chapters' });

const findCreditsOf = (unitId: Id<'units'>, startSeconds: number) =>
  t.run(async (ctx) => {
    const credits = creditsFrom(startSeconds);
    const file = (await primaryFileOf(ctx, unitId))!;
    await ctx.db.patch(file._id, { markers: { credits } });
    await creditsFound(ctx, unitId, credits);
  });

describe('Watch state', () => {
  const save = (seconds: number) => mara.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds });
  const findCredits = (startSeconds: number) => findCreditsOf(pilot, startSeconds);

  test('resume is offered only between 5% and 90% of the duration, and past 90% marks watched and clears position', async () => {
    await fc.assert(
      fc.asyncProperty(fc.double({ min: 0, max: 1200, noNaN: true, noDefaultInfinity: true }), async (seconds) => {
        await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: false });
        const result = await save(seconds);
        if (seconds > 900) {
          expect(result).toEqual({ watched: true, resumeSeconds: null });
          expect(await watchRows()).toMatchObject([{ viewerId: mara.id, unitId: pilot, positionSeconds: 0, watched: true }]);
        } else if (seconds >= 50) {
          expect(result).toEqual({ watched: false, resumeSeconds: seconds });
        } else {
          expect(result).toEqual({ watched: false, resumeSeconds: null });
        }
      }),
      { numRuns: 20, examples: [[49.9], [50], [900], [900.1]] },
    );
    await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: false });
    await save(900);
    expect((await mara.as.query(api.api.player.unit, { unitId: pilot }))!.watch).toEqual({ watched: false, resumeSeconds: 900 });
  });

  test.each([
    { when: 'before 90%', durationMs: PROBE.durationMs, creditsAt: 800, resumeAt49: null },
    { when: 'after 90%', durationMs: PROBE.durationMs, creditsAt: 950, resumeAt49: null },
    { when: 'in a file of unknown length', durationMs: undefined, creditsAt: 800, resumeAt49: 49 },
  ])('credits that start $when mark watched from their start, and resume is offered up to it', async ({ durationMs, creditsAt, resumeAt49 }) => {
    await t.run(async (ctx) => {
      const file = (await ctx.db.query('files').first())!;
      await ctx.db.patch(file._id, { probe: { ...PROBE, durationMs }, markers: { credits: creditsFrom(creditsAt) } });
    });
    expect(await save(49)).toEqual({ watched: false, resumeSeconds: resumeAt49 });
    expect(await save(50)).toEqual({ watched: false, resumeSeconds: 50 });
    expect(await save(creditsAt - 0.1)).toEqual({ watched: false, resumeSeconds: creditsAt - 0.1 });
    expect(await save(creditsAt)).toEqual({ watched: true, resumeSeconds: null });
    expect(await save(300)).toEqual({ watched: true, resumeSeconds: 300 });
  });

  test('in a file of two episodes the last is watched from the credits, the first from 90% of the whole file', async () => {
    const first = await seedUnit(t, workId, 2);
    const last = await seedUnit(t, workId, 3);
    const { fileId } = await seedFile(t, { unitIds: [first, last], probe: PROBE, path: `${SEASON_1}/Show - S01E02-E03.mkv`, inode: '2049:203' });
    await t.run((ctx) => ctx.db.patch(fileId, { markers: { credits: creditsFrom(800) } }));
    const saveIn = (unitId: Id<'units'>, seconds: number) => mara.as.mutation(api.api.player.savePosition, { unitId, seconds });
    expect(await saveIn(last, 850)).toEqual({ watched: true, resumeSeconds: null });
    expect(await saveIn(first, 850)).toEqual({ watched: false, resumeSeconds: 850 });
    expect(await saveIn(first, 901)).toEqual({ watched: true, resumeSeconds: null });
  });

  test('credits found later mark every Viewer who stopped inside them, at the time they last watched, and no one else', async () => {
    const [stoppedBefore, rewatchingBefore, rewatchingInside] = await Promise.all([
      signedIn(t, 'viewer', 'kim'),
      signedIn(t, 'viewer', 'noa'),
      signedIn(t, 'viewer', 'ada'),
    ]);
    const alsoInside = await signedIn(t, 'admin', 'leon');
    await save(850);
    await alsoInside.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds: 800 });
    await stoppedBefore.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds: 799 });
    await rewatchingBefore.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });
    await rewatchingBefore.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds: 300 });
    await rewatchingInside.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: true });
    await rewatchingInside.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds: 850 });
    const before = await watchRows();

    await findCredits(800);

    const inside: string[] = [mara.id, alsoInside.id, rewatchingInside.id];
    expect(await watchRows()).toEqual(before.map((row) => (inside.includes(row.viewerId) ? { ...row, positionSeconds: 0, watched: true } : row)));
  });

  test('a Unit the Viewer set back to unwatched stays so when its credits are reported again', async () => {
    await save(850);
    await findCredits(800);
    await mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched: false });
    await findCredits(800);
    expect(await watchRows()).toMatchObject([{ positionSeconds: 0, watched: false }]);
  });

  test.each([
    { upgrade: 'has no known credits', markers: {} },
    { upgrade: 'has later credits', markers: { credits: creditsFrom(950) } },
  ])('a Unit watched by its credits stays watched after an upgrade whose file $upgrade', async ({ markers }) => {
    await save(850);
    await findCredits(800);
    const { fileId } = await seedFile(t, { unitIds: [pilot], probe: PROBE, path: `${SEASON_1}/Show - S01E01 upgrade.mkv`, inode: '2049:999' });
    await t.run((ctx) => ctx.db.patch(fileId, { markers }));
    expect((await mara.as.query(api.api.player.unit, { unitId: pilot }))!.watch).toEqual({ watched: true, resumeSeconds: null });
    expect(await save(850)).toEqual({ watched: true, resumeSeconds: 850 });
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
    const admin = await signedIn(t, 'admin', 'leon');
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

  test('counts the seasons that hold a shown episode', async () => {
    await seedUnit(t, workId, 1, 'Coming soon', 3);
    await patchUnit(await seedUnit(t, workId, 1, 'Hidden', 4), { monitored: false });
    await settleUnitStates(t);
    expect(await card()).toMatchObject({ kind: 'series', seasons: 3 });
  });

  test('with nothing watched and the first episode not playable, plays the first playable one', async () => {
    await patchUnit(pilot, { derivedState: 'wanted' });
    expect((await work()).units[0]).toMatchObject({ unitId: pilot, state: { name: 'comingSoon' } });
    expect((await work()).nextUnitId).toBe(second);
  });

  test('the next episode is the main one even when it is not playable yet', async () => {
    const comingSoon = await seedUnit(t, workId, 3, 'Coming soon');
    await settleUnitStates(t);
    await markWatched(second);
    expect((await work()).nextUnitId).toBe(comingSoon);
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
      works: [
        {
          workId: movieId,
          kind: 'movie',
          title: 'Film',
          year: 2019,
          durationSeconds: DURATION_SECONDS,
          watch: { watched: false, progress: null },
          state: { name: 'playable' },
        },
      ],
    });
  });
});

describe('what plays on after a Unit', () => {
  const next = (unitId: Id<'units'>) => mara.as.query(api.api.player.next, { unitId });
  const seedPlayable = async (episode: number, season = 1) => {
    const unitId = await seedUnit(t, workId, episode, `S${season}E${episode}`, season);
    await seedFile(t, { unitIds: [unitId], probe: PROBE, path: `${SEASON_1}/Show - S0${season}E0${episode}.mkv`, inode: `2049:${season}0${episode}` });
    return unitId;
  };

  test('the next episode in order, across seasons, with its state, resume point and play sources', async () => {
    const second = await seedPlayable(2);
    const nextSeason = await seedPlayable(1, 2);
    await settleUnitStates(t);
    await mara.as.mutation(api.api.player.savePosition, { unitId: nextSeason, seconds: 300 });
    expect(await next(pilot)).toMatchObject({ name: 'episode', unit: { unitId: second, state: { name: 'playable' } }, playable: { rungDue: false } });
    expect(await next(second)).toMatchObject({ name: 'episode', unit: { unitId: nextSeason, season: 2, episode: 1, watch: { resumeSeconds: 300 } } });
  });

  test('skips hidden Units and specials, and a Unit not playable yet comes with its state and no sources', async () => {
    await patchUnit(await seedUnit(t, workId, 2, 'Hidden'), { monitored: false });
    await seedPlayable(1, 0);
    const airs = await seedUnit(t, workId, 3, 'Airs');
    await patchUnit(airs, { airDateUtc: startOfToday() + 3 * DAY_MS });
    await settleUnitStates(t);
    const after = await next(pilot);
    expect(after).toMatchObject({ name: 'episode', unit: { unitId: airs, state: { name: 'airs' } } });
    expect(after).not.toHaveProperty('playable');
  });

  test('after the last episode the series is done; after a special or a movie nothing plays on', async () => {
    const special = await seedPlayable(1, 0);
    const movieId = await seedShow(t, libraries, { libraryId: libraries.movies, kind: 'movie', title: 'Film', folder: 'Film (2020)' });
    const movie = await t.run((ctx) => ctx.db.insert('units', { workId: movieId, kind: 'movie', monitored: true, derivedState: 'wanted' }));
    await settleUnitStates(t);
    expect(await next(pilot)).toEqual({ name: 'seriesDone' });
    expect(await next(special)).toEqual({ name: 'nothing' });
    expect(await next(movie)).toEqual({ name: 'nothing' });
  });
});

describe('the home', () => {
  let second: Id<'units'>;
  let third: Id<'units'>;
  let kim: Awaited<ReturnType<typeof signedIn>>;

  const playableEpisode = async (show: Id<'works'>, season: number, episode: number) => {
    const unitId = await seedUnit(t, show, episode, `S${season}E${episode}`, season);
    await seedFile(t, { unitIds: [unitId], probe: PROBE, path: `${SEASON_1}/${show} - S0${season}E0${episode}.mkv`, inode: `${show}:${season}:${episode}` });
    return unitId;
  };

  beforeEach(async () => {
    second = await playableEpisode(workId, 1, 2);
    third = await playableEpisode(workId, 2, 1);
    await settleUnitStates(t);
    kim = await signedIn(t, 'viewer', 'kim');
  });

  const home = (viewer = mara) => viewer.as.query(api.api.player.home, {});
  const save = (unitId: Id<'units'>, seconds: number, viewer = mara) => viewer.as.mutation(api.api.player.savePosition, { unitId, seconds });
  const markWatched = (unitId: Id<'units'>) => mara.as.mutation(api.api.player.setWatched, { unitId, watched: true });
  const touchedAt = (unitId: Id<'units'>, updatedAt: number) =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query('watchStates').collect()).find((state) => state.unitId === unitId && state.viewerId === mara.id)!;
      await ctx.db.patch(row._id, { updatedAt });
    });
  const unitIds = (cards: { unitId: Id<'units'> }[]) => cards.map((card) => card.unitId);

  test('a partway Unit whose file goes missing offers no resume: not on Continue watching, not the main button, and Next up goes on past it', async () => {
    await markWatched(pilot);
    await save(second, 300);
    await t.run(async (ctx) => {
      const version = (await ctx.db.query('fileVersions').collect()).find((row) => row.unitId === second)!;
      await ctx.db.patch(version.fileId, { missingSince: Date.now() });
    });
    await settleUnitStates(t);
    expect(await mara.as.query(api.api.player.unit, { unitId: second })).toMatchObject({ state: { name: 'comingSoon' }, watch: { resumeSeconds: null } });
    const { continueWatching, nextUp } = await home();
    expect(continueWatching).toEqual([]);
    expect(unitIds(nextUp)).toEqual([second]);
    expect((await mara.as.query(api.api.player.work, { workId }))!.watch.progress).toBeNull();
  });

  test('Continue watching: partway Units, most recently played first, a series once with its latest; each Viewer sees their own', async () => {
    const movieId = await seedShow(t, libraries, { libraryId: libraries.movies, kind: 'movie', title: 'Film', folder: 'Film (2020)' });
    const movie = await t.run((ctx) => ctx.db.insert('units', { workId: movieId, kind: 'movie', monitored: true, derivedState: 'wanted' }));
    await seedFile(t, { unitIds: [movie], probe: PROBE, path: '/data/library/movies/Film (2020)/Film.mkv', inode: '2049:300' });
    await settleUnitStates(t);
    await save(pilot, 200);
    await save(third, 300);
    await save(movie, 400);
    await touchedAt(pilot, 3000);
    await touchedAt(third, 1000);
    await touchedAt(movie, 2000);
    await save(second, 500, kim);

    const { continueWatching } = await home();
    expect(unitIds(continueWatching)).toEqual([pilot, movie]);
    expect(continueWatching[0]).toMatchObject({ watch: { resumeSeconds: 200 }, state: { name: 'playable' }, work: { workId, title: 'Show', kind: 'series' } });
    expect(unitIds((await home(kim)).continueWatching)).toEqual([second]);
  });

  test('Next up: the episode after the furthest watched one, across seasons; a rewatch does not move it back', async () => {
    await markWatched(second);
    await markWatched(pilot);
    const { nextUp, continueWatching } = await home();
    expect(unitIds(nextUp)).toEqual([third]);
    expect(nextUp[0]).toMatchObject({ season: 2, episode: 1, work: { title: 'Show' } });
    expect(continueWatching).toEqual([]);
    expect((await home(kim)).nextUp).toEqual([]);
  });

  const watchOnEachPage = async (unitId: Id<'units'>) => {
    const played = await mara.as.mutation(api.api.player.play, { unitId });
    if (!('play' in played)) throw new Error(`refused: ${played.error}`);
    const { watched, resumeSeconds } = played.play;
    const work = (await mara.as.query(api.api.player.work, { workId }))!;
    return {
      play: { watched, resumeSeconds },
      title: work.units.find((unit) => unit.unitId === unitId)!.watch,
      unit: (await mara.as.query(api.api.player.unit, { unitId }))!.watch,
      home: (await home()).continueWatching.find((card) => card.unitId === unitId)?.watch,
    };
  };

  test('credits found behind a saved position move the series to its next episode, in the place it had, and every page agrees', async () => {
    const otherShow = await seedShow(t, libraries, { title: 'Other', folder: 'Other' });
    const otherFirst = await playableEpisode(otherShow, 1, 1);
    const otherSecond = await playableEpisode(otherShow, 1, 2);
    await settleUnitStates(t);
    await save(pilot, 850);
    await markWatched(otherFirst);
    await touchedAt(pilot, Date.now() - DAY_MS);
    const partway = { watched: false, resumeSeconds: 850 };
    expect(await watchOnEachPage(pilot)).toEqual({ play: partway, title: partway, unit: partway, home: partway });

    await findCreditsOf(pilot, 800);

    const watched = { watched: true, resumeSeconds: null };
    expect(await watchOnEachPage(pilot)).toEqual({ play: watched, title: watched, unit: watched, home: undefined });
    expect(unitIds((await home()).nextUp)).toEqual([otherSecond, second]);
  });

  test('Next up skips specials and hidden Units, and keeps a next episode that is not playable, with its state', async () => {
    await patchUnit(await seedUnit(t, workId, 3, 'Hidden'), { monitored: false });
    await seedUnit(t, workId, 1, 'Special', 0);
    await settleUnitStates(t);
    await markWatched(second);
    expect(unitIds((await home()).nextUp)).toEqual([third]);

    const comingSoon = await seedUnit(t, workId, 4);
    await settleUnitStates(t);
    expect((await home()).nextUp).toMatchObject([{ unitId: comingSoon, state: { name: 'comingSoon' } }]);
  });

  test('a series leaves Next up while an episode is partway, when its next has no air date, when it has none, or after a year', async () => {
    await markWatched(pilot);
    await save(third, 300);
    expect((await home()).nextUp).toEqual([]);
    await markWatched(third);
    expect((await home()).nextUp).toEqual([]);
    await mara.as.mutation(api.api.player.setWatched, { unitId: third, watched: false });

    await patchUnit(second, { derivedState: 'wanted', airDateUtc: undefined });
    expect((await home()).nextUp).toEqual([]);
    await patchUnit(second, { derivedState: 'ready' });
    expect(unitIds((await home()).nextUp)).toEqual([second]);

    for (const unitId of [pilot, third]) await touchedAt(unitId, Date.now() - 366 * DAY_MS);
    expect((await home()).nextUp).toEqual([]);
  });

  test('Next up order: playable and preparing first, then coming soon, both by the latest watch, then airing soonest first', async () => {
    const shows = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((title) => seedShow(t, libraries, { title, folder: title })));
    const firsts: Id<'units'>[] = [];
    const nexts: Id<'units'>[] = [];
    for (const [i, show] of shows.entries()) {
      firsts.push(await playableEpisode(show, 1, 1));
      nexts.push(i === 0 ? await playableEpisode(show, 1, 2) : await seedUnit(t, show, 2));
    }
    await settleUnitStates(t);
    const [playable, preparing, comingSoon, airsLater, airsSooner] = nexts as [Id<'units'>, Id<'units'>, Id<'units'>, Id<'units'>, Id<'units'>];
    await patchUnit(preparing, { derivedState: 'preparing' });
    await patchUnit(airsLater, { airDateUtc: startOfToday() + 9 * DAY_MS });
    await patchUnit(airsSooner, { airDateUtc: startOfToday() + 2 * DAY_MS });
    const hourAgo = Date.now() - 3_600_000;
    for (const [i, unitId] of firsts.entries()) {
      await markWatched(unitId);
      await touchedAt(unitId, hourAgo + i);
    }
    await markWatched(pilot);
    await touchedAt(pilot, hourAgo - DAY_MS);

    expect(unitIds((await home()).nextUp)).toEqual([preparing, playable, second, comingSoon, airsSooner, airsLater]);
  });

  test('Recently added: Works by when a Unit first became playable, newest first, a series once naming its newest episode', async () => {
    const movieId = await seedShow(t, libraries, { libraryId: libraries.movies, kind: 'movie', title: 'Film', folder: 'Film (2020)' });
    const movie = await t.run((ctx) => ctx.db.insert('units', { workId: movieId, kind: 'movie', monitored: true, derivedState: 'wanted' }));
    const yearAgo = Date.now() - 365 * DAY_MS;
    for (const [unitId, firstPlayableAt] of [
      [pilot, yearAgo],
      [second, yearAgo + DAY_MS],
      [third, Date.now() - DAY_MS],
    ] as const)
      await patchUnit(unitId, { firstPlayableAt });
    await seedFile(t, { unitIds: [movie], probe: PROBE, path: '/data/library/movies/Film (2020)/Film.mkv', inode: '2049:300' });
    await preparingFirstImport(3, 1);
    await settleUnitStates(t);

    const upgrade = await seedFile(t, { unitIds: [pilot], probe: PROBE, path: `${SEASON_1}/Show - S01E01 upgrade.mkv`, inode: '2049:999' });
    await t.run(async (ctx) => {
      for (const version of await ctx.db.query('fileVersions').collect())
        if (version.unitId === pilot && version._id !== upgrade.versionIds[0]) await ctx.db.delete(version._id);
    });
    await settleUnitStates(t);
    expect((await t.run((ctx) => ctx.db.get(pilot)))?.firstPlayableAt).toBe(yearAgo);

    const { recentlyAdded } = await home();
    expect(recentlyAdded.map(({ work, newest }) => [work.title, newest])).toEqual([
      ['Film', { unitId: movie }],
      ['Show', { unitId: third, season: 2, episode: 1 }],
    ]);
    expect(recentlyAdded[1]!.work).toMatchObject({ kind: 'series', seasons: 3, state: { name: 'playable' } });
  });

  test("one row per library, in the Admin's order, each Work once by title, a Work with nothing playable labelled", async () => {
    const waiting = await seedShow(t, libraries, { title: 'Airs Later', folder: 'Airs Later' });
    await patchUnit(await seedUnit(t, waiting, 1), { airDateUtc: startOfToday() + 9 * DAY_MS });
    await settleUnitStates(t);

    const airDate = new Date(startOfToday() + 9 * DAY_MS).toISOString().slice(0, 10);
    expect((await home()).libraries).toEqual([
      {
        libraryId: libraries.series,
        kind: 'series',
        name: 'Series',
        works: [
          expect.objectContaining({ title: 'Airs Later', state: { name: 'airs', airDate } }),
          expect.objectContaining({ title: 'Show', state: { name: 'playable' } }),
        ],
      },
      { libraryId: libraries.movies, kind: 'movies', name: 'Movies', works: [] },
    ]);
  });

  test('a library row holds at most 20 Works', async () => {
    for (let i = 0; i < HOME_ROW_CARDS + 2; i++) await seedShow(t, libraries, { title: `Show ${String(i).padStart(2, '0')}`, folder: `S${i}` });
    expect((await home()).libraries[0]!.works).toHaveLength(HOME_ROW_CARDS);
  });

  test('a caller that is not signed in is refused', async () => {
    await expect(t.query(api.api.player.home, {})).rejects.toThrow(/unauthorized/);
  });
});

describe('cleanup', () => {
  test("a removed Viewer's rows go, in pages, and no one else's", async () => {
    const kim = await signedIn(t, 'viewer', 'kim');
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
