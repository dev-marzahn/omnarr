import type { Marker, MarkerSource } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api } from '../convex/_generated/api';
import type { Doc, Id } from '../convex/_generated/dataModel';
import { enqueueJob } from '../convex/jobs/queue';
import { moveToLibraryNaming } from '../convex/library/naming';
import { checkSeasonsOf } from '../convex/pipeline/markers';
import { decide, promoteToPrimary, start } from '../convex/pipeline/preparation';
import { PREPARED_PROBE, prepareWorker, SEASON_1, seedFile, seedShow, seedUnit, settleUnitStates, type PrepareWorker } from './fakePrepare';
import { markersJobRows, markersWorker, waitingMarkersPayloads } from './markersJobs';
import { asAdmin, drainPool, seedLibraries, setup, worker, type Backend, type Libraries } from './setup';

let t: Backend;
let libraries: Libraries;
let workId: Id<'works'>;
let first: Id<'units'>;
let second: Id<'units'>;
let preparing: PrepareWorker;
let detection: ReturnType<typeof markersWorker>;

beforeEach(async () => {
  vi.useFakeTimers();
  t = setup();
  libraries = await seedLibraries(t);
  workId = await seedShow(t, libraries);
  first = await seedUnit(t, workId, 1);
  second = await seedUnit(t, workId, 2);
  preparing = await prepareWorker(t);
  detection = markersWorker(t, preparing.sessionId);
});
afterEach(() => {
  vi.useRealTimers();
});

const settle = () => drainPool(t);
const file = (fileId: Id<'files'>) => t.run((ctx) => ctx.db.get(fileId));
const pathOf = (name: string) => `${SEASON_1}/${name}.mp4`;
const marker = (startSeconds: number, source: MarkerSource = 'fingerprint'): Marker => ({ startSeconds, endSeconds: startSeconds + 60, source });

async function seedPrimary(unitIds: Id<'units'>[], name: string): Promise<Id<'files'>> {
  const { fileId } = await seedFile(t, { unitIds, path: pathOf(name), inode: `2049:${name}`, probe: PREPARED_PROBE, fits: true });
  return fileId;
}

const check = async (...fileIds: Id<'files'>[]) => {
  await t.run((ctx) => checkSeasonsOf(ctx, fileIds));
  await settle();
};

async function land(unitIds: Id<'units'>[], name: string): Promise<Id<'files'>> {
  const fileId = await seedPrimary(unitIds, name);
  await check(fileId);
  return fileId;
}

async function upgrade(unitId: Id<'units'>, name: string): Promise<Id<'files'>> {
  const fileId = await seedPrimary([unitId], name);
  await t.run((ctx) => promoteToPrimary(ctx, fileId, [unitId], { retireOld: true }));
  await check(fileId);
  return fileId;
}

const askedOf = async () => (await waitingMarkersPayloads(t)).map(({ files }) => files.map(({ fileId }) => fileId));
const setMarkers = (fileId: Id<'files'>, markers: Doc<'files'>['markers']) => t.run((ctx) => ctx.db.patch(fileId, { markers }));

async function finishRelocation(action: 'renameLibraryFile' | 'moveLibraryFile', path: string): Promise<void> {
  const claimed = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId: preparing.sessionId, class: 'maintenance', max: 10 });
  const job = claimed.find(({ payload }) => payload.class === 'maintenance' && payload.action === action)!;
  await t.mutation(api.jobs.queue.complete, { ...worker, jobId: job.jobId, leaseEpoch: job.leaseEpoch, result: { class: 'maintenance', action, path } });
  await settle();
}

async function rename(fileId: Id<'files'>, name: string): Promise<void> {
  const from = (await file(fileId))!.path;
  const to = pathOf(name);
  await t.run((ctx) =>
    enqueueJob(ctx, {
      payload: { class: 'maintenance', action: 'renameLibraryFile', fileId, from, to, sidecars: [] },
      idempotencyKey: `renameLibraryFile:${fileId}:${to}`,
    }),
  );
  await finishRelocation('renameLibraryFile', to);
}

async function move(fileId: Id<'files'>, name: string): Promise<void> {
  await t.run((ctx) => moveToLibraryNaming(ctx, fileId));
  await finishRelocation('moveLibraryFile', pathOf(name));
}

describe('what queues a detection job', () => {
  test("a prepared copy that becomes the Primary queues its season's job, with every episode of that season and no other's", async () => {
    const nextSeason = await seedUnit(t, workId, 1, 'Later', 2);
    await seedPrimary([nextSeason], 'S02E01');
    const neighbour = await seedPrimary([second], 'S01E02');
    const { fileId: source } = await seedFile(t, { unitIds: [first] });
    await t.run((ctx) => decide(ctx, source));
    await settle();
    expect(await askedOf()).toEqual([]);

    const { result } = await preparing.prepareNext();
    await settle();

    const [payload, ...others] = await waitingMarkersPayloads(t);
    expect(others).toEqual([]);
    expect(payload!.workKind).toBe('series');
    expect(payload!.files.map(({ path }) => path)).toEqual([!result.noChange && result.outputPath, pathOf('S01E02')]);
    expect(payload!.files[1]).toEqual({ fileId: neighbour, path: pathOf('S01E02'), inode: '2049:S01E02', needsMarkers: true });
  });

  test("a film's job holds its one file", async () => {
    const filmId = await seedShow(t, libraries, { libraryId: libraries.movies, kind: 'movie', title: 'Film', folder: 'Film (2020)' });
    const film = await t.run((ctx) => ctx.db.insert('units', { workId: filmId, kind: 'movie', monitored: true, derivedState: 'wanted' }));
    const fileId = await land([film], 'Film');
    expect(await waitingMarkersPayloads(t)).toMatchObject([{ workKind: 'movie', files: [{ fileId }] }]);
  });

  describe.each([
    ['rename', rename],
    ['move to library naming', move],
  ])('a %s', (_, relocate) => {
    test('keeps the markers and queues nothing', async () => {
      const fileId = await seedPrimary([first], 'S01E01');
      const markers = { intro: marker(10), credits: marker(1300) };
      await setMarkers(fileId, markers);
      await relocate(fileId, 'S01E01 - Pilot');
      expect(await file(fileId)).toMatchObject({ path: pathOf('S01E01 - Pilot'), markers });
      expect(await markersJobRows(t)).toEqual([]);
    });

    test('gives a job already waiting the new path', async () => {
      const fileId = await land([first], 'S01E01');
      await relocate(fileId, 'S01E01 - Pilot');
      expect(await waitingMarkersPayloads(t)).toMatchObject([{ files: [{ fileId, path: pathOf('S01E01 - Pilot') }] }]);
    });
  });

  test('a file renamed before the running job could read it is checked again; one renamed after is not', async () => {
    const unread = await land([first], 'S01E01');
    const read = await land([second], 'S01E02');
    const job = await detection.claim();
    await rename(unread, 'S01E01 - Pilot');
    await detection.report(job, [[read, {}]]);
    await settle();
    expect(await askedOf()).toEqual([[unread, read]]);

    const again = await detection.claim();
    await rename(read, 'S01E02 - Second');
    await detection.report(again, [
      [unread, {}],
      [read, {}],
    ]);
    await settle();
    expect(await askedOf()).toEqual([]);
  });

  test('only an episode with its intro and its credits from chapters is left out of the search for markers', async () => {
    const chapters = marker(10, 'chapters');
    const cases: [Doc<'files'>['markers'], boolean][] = [
      [undefined, true],
      [{ intro: chapters }, true],
      [{ credits: chapters }, true],
      [{ intro: chapters, credits: marker(1300) }, true],
      [{ intro: marker(10), credits: chapters }, true],
      [{ intro: chapters, credits: marker(1300, 'chapters') }, false],
    ];
    const fileIds: Id<'files'>[] = [];
    for (const [index, [markers]] of cases.entries()) {
      const fileId = await seedPrimary([await seedUnit(t, workId, index + 1, undefined, 3)], `S03E0${index + 1}`);
      await setMarkers(fileId, markers);
      fileIds.push(fileId);
    }
    await check(fileIds[0]!);
    const [payload] = await waitingMarkersPayloads(t);
    expect(payload!.files.map(({ needsMarkers }) => needsMarkers)).toEqual(cases.map(([, needed]) => needed));
  });
});

describe('one job at a time for a season', () => {
  test('episodes that land one by one share the waiting job', async () => {
    const landed = [await land([first], 'S01E01'), await land([second], 'S01E02')];
    expect(await askedOf()).toEqual([landed]);
  });

  test('episodes that land while a job runs get one more job, once it has ended', async () => {
    const examined = await land([first], 'S01E01');
    const job = await detection.claim();
    const third = await seedUnit(t, workId, 3);
    const landed = [await land([second], 'S01E02'), await land([third], 'S01E03')];
    expect(await askedOf()).toEqual([]);

    await detection.report(job, [[examined, {}]]);
    await settle();
    expect(await askedOf()).toEqual([[examined, ...landed]]);

    await detection.report(await detection.claim(), []);
    await settle();
    expect(await askedOf()).toEqual([]);
  });

  test('a running job its worker gives back stays the only one, and the episode that landed meanwhile is still checked', async () => {
    const examined = await land([first], 'S01E01');
    const job = await detection.claim();
    const landed = await land([second], 'S01E02');
    await detection.release(job);
    expect(await askedOf()).toEqual([[examined]]);

    await detection.report(await detection.claim(), [[examined, {}]]);
    await settle();
    expect(await askedOf()).toEqual([[examined, landed]]);
  });
});

describe("a job's report", () => {
  test("replaces both of a file's markers, an empty one removes them, and a file left out keeps its own", async () => {
    const third = await seedUnit(t, workId, 3);
    const [replaced, emptied, leftOut] = [await seedPrimary([first], 'S01E01'), await seedPrimary([second], 'S01E02'), await seedPrimary([third], 'S01E03')];
    const old = { intro: marker(10), credits: marker(1300) };
    for (const fileId of [replaced, emptied, leftOut]) await setMarkers(fileId, old);
    await check(replaced);

    await detection.report(await detection.claim(), [
      [replaced, { intro: marker(20) }],
      [emptied, {}],
    ]);

    expect((await file(replaced))!.markers).toEqual({ intro: marker(20) });
    expect((await file(emptied))!.markers).toBeUndefined();
    expect((await file(leftOut))!.markers).toEqual(old);
  });

  test("an upgraded episode starts without markers and is asked for again, while the season's others keep theirs", async () => {
    const old = await seedPrimary([first], 'S01E01');
    const neighbour = await seedPrimary([second], 'S01E02');
    const markers = { intro: marker(10) };
    for (const fileId of [old, neighbour]) await setMarkers(fileId, markers);

    const better = await upgrade(first, 'S01E01 better');

    expect((await file(better))!.markers).toBeUndefined();
    expect((await file(neighbour))!.markers).toEqual(markers);
    expect(await askedOf()).toEqual([[better, neighbour]]);
  });

  test('a file that stopped being the Primary while the job ran gets no markers, kept on disk or not, and its replacement is checked next', async () => {
    const kept = await land([first], 'S01E01');
    const deleted = await land([second], 'S01E02');
    await t.run((ctx) => ctx.db.patch(kept, { origin: 'scan' }));
    const job = await detection.claim();
    const better = [await upgrade(first, 'S01E01 better'), await upgrade(second, 'S01E02 better')];

    await detection.report(job, [
      [kept, { intro: marker(10) }],
      [deleted, { intro: marker(10) }],
    ]);
    await settle();

    expect((await file(kept))!.markers).toBeUndefined();
    expect(await file(deleted)).toBeNull();
    for (const fileId of better) expect((await file(fileId))!.markers).toBeUndefined();
    expect(await askedOf()).toEqual([better]);
  });

  test('a file replaced on disk while the job ran gets no markers from the old content and is checked again', async () => {
    const fileId = await land([first], 'S01E01');
    const job = await detection.claim();
    await t.run((ctx) => ctx.db.patch(fileId, { inode: '2049:replaced' }));
    await check(fileId);
    await detection.report(job, [[fileId, { intro: marker(10) }]]);
    await settle();
    expect((await file(fileId))!.markers).toBeUndefined();
    expect(await askedOf()).toEqual([[fileId]]);
  });
});

describe('Viewers who stopped inside credits that become known', () => {
  const stop = (viewerId: string, unitId: Id<'units'>, positionSeconds: number) =>
    t.run((ctx) => ctx.db.insert('watchStates', { viewerId, unitId, positionSeconds, watched: false, updatedAt: 1 }));
  const watchOf = async (id: Id<'watchStates'>) => {
    const { positionSeconds, watched } = (await t.run((ctx) => ctx.db.get(id)))!;
    return { positionSeconds, watched };
  };
  const watched = { positionSeconds: 0, watched: true };
  const stoppedAt = (positionSeconds: number) => ({ positionSeconds, watched: false });

  test('a report that brings the first credits marks them watched, and leaves who stopped earlier', async () => {
    const fileId = await land([first], 'S01E01');
    const inside = await stop('mara', first, 1300);
    const earlier = await stop('noor', first, 1299);
    await detection.report(await detection.claim(), [[fileId, { credits: marker(1300) }]]);
    expect(await watchOf(inside)).toEqual(watched);
    expect(await watchOf(earlier)).toEqual(stoppedAt(1299));
  });

  test.each([
    ['repeats', 1300],
    ['moves', 1200],
  ])('a report that %s known credits marks no one', async (_, startSeconds) => {
    const fileId = await seedPrimary([first], 'S01E01');
    await setMarkers(fileId, { credits: marker(1300) });
    await check(fileId);
    const inside = await stop('mara', first, 1350);
    await detection.report(await detection.claim(), [[fileId, { credits: marker(startSeconds) }]]);
    expect((await file(fileId))!.markers).toEqual({ credits: marker(startSeconds) });
    expect(await watchOf(inside)).toEqual(stoppedAt(1350));
  });

  test('a Unit set back to unwatched stays so when its credits are reported again', async () => {
    const fileId = await land([first], 'S01E01');
    const state = await stop('mara', first, 1350);
    const report = async () => detection.report(await detection.claim(), [[fileId, { credits: marker(1300) }]]);
    await report();
    expect(await watchOf(state)).toEqual(watched);
    await t.run((ctx) => ctx.db.patch(state, stoppedAt(0)));
    await check(fileId);
    await report();
    expect(await watchOf(state)).toEqual(stoppedAt(0));
  });

  test('a file of two episodes marks only the last one, whose credits they are', async () => {
    const fileId = await land([first, second], 'S01E01-E02');
    const states = [await stop('mara', first, 1350), await stop('mara', second, 1350)];
    await detection.report(await detection.claim(), [[fileId, { credits: marker(1300) }]]);
    expect(await Promise.all(states.map(watchOf))).toEqual([stoppedAt(1350), watched]);
  });

  test('a kept original restored with its credits marks who stopped inside them on the prepared copy, without a report', async () => {
    const { fileId: original } = await seedFile(t, { unitIds: [first], path: '/data/originals/S01E01.mp4', probe: PREPARED_PROBE, kind: 'original' });
    const preparedCopy = await seedPrimary([first], 'S01E01');
    await setMarkers(original, { credits: marker(1300, 'chapters') });
    const inside = await stop('mara', first, 1350);
    const earlier = await stop('noor', first, 1200);
    await t.run((ctx) => start(ctx, original, 'manual'));
    expect((await file(preparedCopy))!.markers).toBeUndefined();

    await preparing.prepareNext({ restored: true, steps: [] });

    expect(await watchOf(inside)).toEqual(watched);
    expect(await watchOf(earlier)).toEqual(stoppedAt(1200));
    expect(await markersJobRows(t)).toEqual([]);
  });
});

describe('detection stays in the background', () => {
  test('an episode reads ready while its job waits, runs and fails for good; no Issue is raised, and the next change to the season tries again', async () => {
    const stateOf = async () => {
      await settleUnitStates(t);
      return (await t.run((ctx) => ctx.db.get(first)))!.derivedState;
    };
    const fileId = await land([first], 'S01E01');
    expect(await stateOf()).toBe('ready');
    const job = await detection.claim();
    expect(await stateOf()).toBe('ready');
    await detection.fail(job, 'pipelineError');
    await settle();
    expect(await stateOf()).toBe('ready');
    expect((await markersJobRows(t)).map(({ status }) => status)).toEqual(['failed']);
    expect(await t.run((ctx) => ctx.db.query('issues').collect())).toEqual([]);

    const landed = await land([second], 'S01E02');
    expect(await askedOf()).toEqual([[fileId, landed]]);
  });

  test('deleting the Work cancels the job that waits and the one that runs', async () => {
    const nextSeason = await seedUnit(t, workId, 1, 'Later', 2);
    await land([first], 'S01E01');
    const running = await detection.claim();
    await land([nextSeason], 'S02E01');
    const waiting = (await markersJobRows(t)).find((job) => job.status === 'queued')!;

    const admin = await asAdmin(t);
    await admin.mutation(api.api.library.deleteWork, { workId, deleteFiles: false });

    expect((await t.run((ctx) => ctx.db.get(waiting._id)))!.status).toBe('cancelled');
    expect((await t.run((ctx) => ctx.db.get(running.jobId)))!.cancelRequested).toBe(true);
    await detection.fail(running, 'cancelled');
    await settle();
    expect(await markersJobRows(t)).toEqual([]);
  });
});
