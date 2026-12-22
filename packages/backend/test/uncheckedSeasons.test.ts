import { runToCompletion } from '@convex-dev/migrations';
import migrationsComponent from '@convex-dev/migrations/test';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { components, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { checkSeasonsOf, UNCHECKED_SEASONS_PER_RUN } from '../convex/pipeline/markers';
import { PREPARED_PROBE, prepareWorker, SEASON_1, seedFile, seedShow, seedUnit } from './fakePrepare';
import { fileCheckWorker } from './fileCheckWorker';
import { markersJobRows, markersWorker, waitingMarkersPayloads } from './markersJobs';
import { drainPool, seedLibraries, setup, type Backend, type Libraries } from './setup';

let t: Backend;
let libraries: Libraries;
let workId: Id<'works'>;
let detection: ReturnType<typeof markersWorker>;
let checkFiles: ReturnType<typeof fileCheckWorker>;

beforeEach(async () => {
  vi.useFakeTimers();
  t = setup();
  migrationsComponent.register(t);
  libraries = await seedLibraries(t);
  workId = await seedShow(t, libraries);
  const { sessionId } = await prepareWorker(t);
  detection = markersWorker(t, sessionId);
  checkFiles = fileCheckWorker(t, sessionId, libraries);
});
afterEach(() => {
  vi.useRealTimers();
});

const seedPrimary = async (unitId: Id<'units'>, name: string): Promise<Id<'files'>> =>
  (await seedFile(t, { unitIds: [unitId], path: `${SEASON_1}/${name}.mp4`, inode: `2049:${name}`, probe: PREPARED_PROBE, fits: true })).fileId;
const seedEpisode = async (season: number, episode: number) => seedPrimary(await seedUnit(t, workId, episode, undefined, season), `S${season}E${episode}`);

const upgrade = () => t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0020_record_unchecked_seasons'].default));
const recorded = () => t.run((ctx) => ctx.db.query('uncheckedSeasons').collect());
const runCron = async () => {
  await t.mutation(internal.pipeline.markers.queueUncheckedSeasons, {});
  await drainPool(t);
};
const land = async (fileId: Id<'files'>) => {
  await t.run((ctx) => checkSeasonsOf(ctx, [fileId]));
  await drainPool(t);
};
const askedOf = async () => (await waitingMarkersPayloads(t)).map(({ files }) => files.map(({ fileId }) => fileId));
const claimedFiles = async () => (await detection.claim()).payload.files.map(({ fileId }) => fileId);

test('after an upgrade each season and film with a Primary gets one job, and a later run adds none', async () => {
  const firstSeason = [await seedEpisode(1, 1), await seedEpisode(1, 2)];
  const secondSeason = [await seedEpisode(2, 1)];
  await seedUnit(t, workId, 1, undefined, 3);
  const filmId = await seedShow(t, libraries, { libraryId: libraries.movies, kind: 'movie', title: 'Film', folder: 'Film (2020)' });
  const film = await t.run((ctx) => ctx.db.insert('units', { workId: filmId, kind: 'movie', monitored: true, derivedState: 'wanted' }));
  const filmFile = await seedPrimary(film, 'Film');

  await upgrade();
  await runCron();
  expect(await askedOf()).toEqual([firstSeason, secondSeason, [filmFile]]);

  for (let job = 0; job < 3; job++) await detection.report(await detection.claim(), []);
  await upgrade();
  await runCron();
  expect((await markersJobRows(t)).map(({ status }) => status)).toEqual(['done', 'done', 'done']);
});

test('a new install records nothing, and what lands on it is checked once', async () => {
  await upgrade();
  const fileId = await seedEpisode(1, 1);
  await land(fileId);
  await runCron();
  expect(await askedOf()).toEqual([[fileId]]);
});

test.each(['queued', 'done'] as const)('a season recorded again after its job was %s gets no second one', async (status) => {
  const fileId = await seedEpisode(1, 1);
  await upgrade();
  await runCron();
  if (status === 'done') await detection.report(await detection.claim(), [[fileId, {}]]);

  await t.run((ctx) => ctx.db.insert('uncheckedSeasons', { workId, season: 1 }));
  await runCron();

  expect((await markersJobRows(t)).map((job) => job.status)).toEqual([status]);
  expect(await recorded()).toEqual([]);
});

test('a missing file is left out, and a season with nothing else is checked once it is found', async () => {
  const [present, missing, onlyMissing] = [await seedEpisode(1, 1), await seedEpisode(1, 2), await seedEpisode(2, 1)];
  await t.run(async (ctx) => {
    for (const fileId of [missing, onlyMissing]) await ctx.db.patch(fileId, { missingSince: 1 });
  });
  await upgrade();
  await runCron();
  expect(await askedOf()).toEqual([[present]]);

  await t.run((ctx) => ctx.db.patch(onlyMissing, { missingSince: undefined }));
  await land(onlyMissing);
  expect(await askedOf()).toEqual([[present], [onlyMissing]]);
});

test.each(['reports no file', 'fails for good'] as const)(
  'a library job that %s while the share is down is asked for again once the file check finds the files, until they are reported',
  async (outcome) => {
    const episodes = [await seedEpisode(1, 1), await seedEpisode(1, 2)];
    await upgrade();
    await runCron();
    if (outcome === 'fails for good') await detection.fail(await detection.claim(), 'pipelineError');
    else await detection.report(await detection.claim(), []);

    await checkFiles({ roots: { series: 'missing' } });
    await runCron();
    expect(await askedOf()).toEqual([]);

    await checkFiles();
    await drainPool(t);
    expect(await askedOf()).toEqual([episodes]);
    const landed = await seedEpisode(2, 1);
    await land(landed);
    expect(await claimedFiles()).toEqual([landed]);

    await detection.report(
      await detection.claim(),
      episodes.map((fileId) => [fileId, {}]),
    );
    await checkFiles();
    await drainPool(t);
    expect(await askedOf()).toEqual([]);
  },
);

test('a file no job can read is asked for once per file check, not over and over', async () => {
  const [readable, unreadable] = [await seedEpisode(1, 1), await seedEpisode(1, 2)];
  await upgrade();
  await runCron();
  for (let round = 0; round < 2; round++) {
    await detection.report(await detection.claim(), [[readable, {}]]);
    await runCron();
    expect(await askedOf()).toEqual([]);
    await checkFiles();
    await drainPool(t);
    expect(await askedOf()).toEqual([[readable, unreadable]]);
    expect(await markersJobRows(t)).toHaveLength(1);
  }
});

test('a file that just arrived is checked before the library, in its own job or in the one its season waits with', async () => {
  const [stored, joined] = [await seedEpisode(1, 1), await seedEpisode(2, 1)];
  await upgrade();
  await runCron();
  const landed = await seedEpisode(3, 1);
  await land(landed);
  const joining = await seedEpisode(2, 2);
  await land(joining);

  expect(await claimedFiles()).toEqual([joined, joining]);
  expect(await claimedFiles()).toEqual([landed]);
  expect(await claimedFiles()).toEqual([stored]);
});

test('a library job that is given back after an episode joined its season goes before the rest of the library', async () => {
  const [other, examined] = [await seedEpisode(1, 1), await seedEpisode(2, 1)];
  await upgrade();
  await runCron();
  const running = [await detection.claim(), await detection.claim()];
  await land(await seedEpisode(2, 2));
  for (const job of running) await detection.release(job);

  expect(await claimedFiles()).toEqual([examined]);
  expect(await claimedFiles()).toEqual([other]);
});

test('a big library is queued a page at a time, each season once', async () => {
  const seasons = UNCHECKED_SEASONS_PER_RUN + 1;
  for (let season = 1; season <= seasons; season++) await seedEpisode(season, 1);
  await upgrade();

  await runCron();
  expect(await askedOf()).toHaveLength(UNCHECKED_SEASONS_PER_RUN);
  expect(await recorded()).toHaveLength(1);

  await runCron();
  expect(new Set((await markersJobRows(t)).map(({ season }) => season)).size).toBe(seasons);
  expect(await markersJobRows(t)).toHaveLength(seasons);
  expect(await recorded()).toEqual([]);
});
