import { DEFAULT_DEVICES, type LeasedJob, type RungHeight } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, internal } from '../convex/_generated/api';
import type { Doc, Id } from '../convex/_generated/dataModel';
import { unitSnapshot } from '../convex/lib/derivedState';
import { publishAt, unitsRetitled } from '../convex/library/naming';
import { syncRungs } from '../convex/pipeline/ladder';
import { decide, retireOldVersions } from '../convex/pipeline/preparation';
import { playablePrimary } from '../convex/pipeline/upgrades';
import { PREPARED_PROBE, prepareWorker, SEASON_1, seedFile, seedShow, seedUnit, type PrepareWorker } from './fakePrepare';
import { asAdmin, seedLibraries, setup, worker, type Backend, type Libraries } from './setup';

let t: Backend;
let admin: Awaited<ReturnType<typeof asAdmin>>;
let libraries: Libraries;
let workId: Id<'works'>;
let pilot: Id<'units'>;
let w: PrepareWorker;
let leasedRungs: LeasedJob[];

beforeEach(async () => {
  leasedRungs = [];
  vi.useFakeTimers();
  t = setup();
  admin = await asAdmin(t, 30 * 86_400_000);
  libraries = await seedLibraries(t);
  workId = await seedShow(t, libraries);
  pilot = await seedUnit(t, workId, 2, 'Pilot');
  w = await prepareWorker(t);
});
afterEach(() => {
  vi.useRealTimers();
});

const LADDER_SEASON_1 = '/data/ladder/series/Show (2019) [tmdbid-123]/Season 01';
const PILOT_PATH = `${SEASON_1}/Show (2019) - S01E02 - Pilot.mp4`;
const PILOT_720 = `${LADDER_SEASON_1}/Show (2019) - S01E02 - Pilot - 720p.mp4`;

type Table = 'renditions' | 'jobs' | 'files' | 'fileVersions' | 'publications' | 'issues' | 'fileUnits';
const all = <T extends Table>(table: T) => t.run((ctx) => ctx.db.query(table).collect()) as Promise<Doc<T>[]>;
const get = <T extends 'units' | 'files' | 'renditions' | 'jobs'>(id: Id<T>) => t.run((ctx) => ctx.db.get(id)) as Promise<Doc<T> | null>;
const settle = () => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1_000));
const stateOf = async (unitId: Id<'units'>) => (await get(unitId))!.derivedState;

const tick = async (rungs: RungHeight[]) => {
  await admin.mutation(api.api.playback.update, {
    libraryId: libraries.series,
    draft: { mode: 'devices', devices: DEFAULT_DEVICES, keepOriginal: false, rungs },
  });
  await settle();
};
const rungRenditions = async () => (await all('renditions')).filter((rendition) => rendition.rungHeight !== undefined);
const pendingRungs = async () => (await rungRenditions()).filter((rendition) => rendition.state === 'pending');
const rungFiles = async () => (await all('files')).filter((file) => file.path.startsWith('/data/ladder/'));
const rungVersions = async () => (await all('fileVersions')).filter((version) => version.kind === 'rung');
const deletedPaths = async () =>
  (await all('jobs')).flatMap((job) => (job.payload?.class === 'maintenance' && job.payload.action === 'deleteLibraryFiles' ? job.payload.paths : []));

async function fittingPrimary(unitIds: Id<'units'>[], path = PILOT_PATH, origin: Doc<'files'>['origin'] = 'download'): Promise<Id<'files'>> {
  const { fileId } = await seedFile(t, { unitIds, path, probe: PREPARED_PROBE, fits: true, origin });
  await t.run((ctx) => decide(ctx, fileId));
  return fileId;
}

const claimRungs = (): Promise<LeasedJob[]> => t.mutation(api.jobs.queue.claim, { ...worker, sessionId: w.sessionId, class: 'rung', max: 20 });

async function makeRung(job: LeasedJob): Promise<void> {
  if (job.payload.class !== 'rung') throw new Error(`not a rung job: ${job.payload.class}`);
  await t.mutation(api.jobs.queue.complete, {
    ...worker,
    jobId: job.jobId,
    leaseEpoch: job.leaseEpoch,
    result: { class: 'rung', outputPath: job.payload.outputPath, sizeBytes: 300_000_000, inode: `2049:${job.payload.height}`, probe: PREPARED_PROBE },
  });
  await settle();
}

async function makeRungOf(sourceFileId: Id<'files'>, height: RungHeight): Promise<void> {
  const isIt = (leased: LeasedJob) => leased.payload.class === 'rung' && leased.payload.sourceFileId === sourceFileId && leased.payload.height === height;
  if (!leasedRungs.some(isIt)) leasedRungs.push(...(await claimRungs()));
  const job = leasedRungs.find(isIt);
  if (!job) throw new Error(`no ${height}p Rung job of ${sourceFileId}`);
  await makeRung(job);
}

async function failTwice(failureCode: 'transcodeFailed', detail: string): Promise<void> {
  const [first] = await claimRungs();
  await w.fail(first!, failureCode, detail);
  await t.mutation(internal.jobs.queue.wake, { jobId: first!.jobId });
  const [second] = await claimRungs();
  await w.fail(second!, failureCode, detail);
  await settle();
}

describe('a Primary queues its Rungs', () => {
  test('an imported Primary queues one Rung job per ticked height below its own; the Unit reads ready, not preparing', async () => {
    await tick([1080, 720, 480]);
    const primary = await fittingPrimary([pilot]);

    const rungs = await rungRenditions();
    expect(rungs.map((rendition) => rendition.rungHeight).sort((a, b) => a! - b!)).toEqual([480, 720]);
    expect(rungs.every((rendition) => rendition.sourceFileId === primary && rendition.reason === 'import')).toBe(true);
    const jobs = (await all('jobs')).filter((job) => job.class === 'rung');
    expect(jobs).toHaveLength(2);
    const payload720 = jobs.map((job) => job.payload).find((payload) => payload?.class === 'rung' && payload.height === 720);
    expect(payload720).toMatchObject({ class: 'rung', sourceFileId: primary, sourcePath: PILOT_PATH, outputPath: PILOT_720 });
    expect(await stateOf(pilot)).toBe('ready');
    expect(await t.run(async (ctx) => (await unitSnapshot(ctx, (await ctx.db.get(pilot))!, Date.now())).hasPendingRendition)).toBe(false);
  });

  test('a profile that ticks no Rung queues none', async () => {
    await fittingPrimary([pilot]);
    expect(await rungRenditions()).toEqual([]);
    expect((await all('jobs')).filter((job) => job.class === 'rung')).toEqual([]);
  });

  test('a file that needs preparing gets its Rungs only once its prepared file is the Primary', async () => {
    await tick([720]);
    const { fileId: source } = await seedFile(t, { unitIds: [pilot] });
    await t.run((ctx) => decide(ctx, source));
    expect(await rungRenditions()).toEqual([]);

    await w.prepareNext();
    await settle();
    expect(await rungRenditions()).toEqual([]);
    await w.publishAll();
    await settle();

    const prepared = (await all('fileVersions')).find((version) => version.kind === 'primary')!.fileId;
    expect(prepared).not.toBe(source);
    expect((await pendingRungs()).map((rendition) => [rendition.sourceFileId, rendition.rungHeight])).toEqual([[prepared, 720]]);
  });

  test.each([
    ['finds nothing to change', (job: LeasedJob) => w.complete(job, { class: 'prepare', noChange: true })],
    ['fails, from the file that still plays', (job: LeasedJob) => w.fail(job, 'pipelineError', 'source file missing')],
  ])('a Rung ticked while its file prepares is queued once the preparation %s', async (_, settlePreparation) => {
    const { fileId: source } = await seedFile(t, { unitIds: [pilot] });
    await t.run((ctx) => decide(ctx, source));
    await tick([720]);
    expect(await rungRenditions()).toEqual([]);

    const [job] = await w.claim();
    await settlePreparation(job!);
    await settle();

    expect((await pendingRungs()).map((rendition) => [rendition.sourceFileId, rendition.rungHeight])).toEqual([[source, 720]]);
  });

  test('a made Rung is a file under the ladder with a Rung version per Unit, never linked to a Unit nor published', async () => {
    await tick([720]);
    const third = await seedUnit(t, workId, 3, 'Second Light');
    const primary = await fittingPrimary([pilot, third]);
    const publicationsBefore = (await all('publications')).length;
    await makeRungOf(primary, 720);

    const [file] = await rungFiles();
    expect(file).toMatchObject({ path: PILOT_720, origin: 'prepared', role: 'rendition' });
    const versions = (await rungVersions()).map((version) => [version.unitId, version.fileId, version.kind === 'rung' && version.primaryFileId]);
    expect(versions).toHaveLength(2);
    expect(versions).toEqual(
      expect.arrayContaining([
        [pilot, file!._id, primary],
        [third, file!._id, primary],
      ]),
    );
    expect((await all('fileUnits')).filter((link) => link.fileId === file!._id)).toEqual([]);
    expect(await all('publications')).toHaveLength(publicationsBefore);
    expect((await all('jobs')).filter((job) => job.class === 'publish')).toEqual([]);
    expect((await rungRenditions())[0]).toMatchObject({ state: 'done', outputFileId: file!._id });
    expect(await stateOf(pilot)).toBe('ready');
  });

  test('a Rung version whose file row is gone is dropped when the Rung is queued again, leaving one version per height', async () => {
    await tick([720]);
    const primary = await fittingPrimary([pilot]);
    await makeRungOf(primary, 720);
    const [rung] = await rungFiles();
    await t.run((ctx) => ctx.db.delete(rung!._id));

    await t.run((ctx) => syncRungs(ctx, primary, 'retry'));

    expect(await rungVersions()).toEqual([]);
    expect((await pendingRungs()).map((rendition) => [rendition.sourceFileId, rendition.rungHeight])).toEqual([[primary, 720]]);
  });
});

describe('ticking and unticking a Rung', () => {
  test('ticking queues the Rung for every Primary of the library, page after page', async () => {
    const PRIMARIES = 120;
    for (let episode = 1; episode <= PRIMARIES; episode++) {
      const unitId = episode === 2 ? pilot : await seedUnit(t, workId, episode);
      await seedFile(t, { unitIds: [unitId], path: `${SEASON_1}/E${episode}.mp4`, probe: PREPARED_PROBE, fits: true });
    }
    await tick([720]);
    const queued = await pendingRungs();
    expect(queued).toHaveLength(PRIMARIES);
    expect(new Set(queued.map((rendition) => rendition.sourceFileId)).size).toBe(PRIMARIES);
    expect(queued.every((rendition) => rendition.reason === 'profileEdit')).toBe(true);
  });

  test("unticking cancels the Rung's pending jobs and deletes its files, and nothing else: not the Primary, a kept original, a scanned file or another Unit's file", async () => {
    const third = await seedUnit(t, workId, 3, 'Second Light');
    const scanned = await fittingPrimary([pilot], PILOT_PATH, 'scan');
    const { fileId: original } = await seedFile(t, { unitIds: [pilot], path: '/data/originals/series/pilot.mkv', kind: 'original', published: false });
    await tick([720, 480]);
    await makeRungOf(scanned, 720);
    await makeRungOf(scanned, 480);
    const other = await fittingPrimary([third], `${SEASON_1}/Show (2019) - S01E03 - Second Light.mp4`);
    expect(await pendingRungs()).toHaveLength(2);

    await tick([720]);
    const pilot480 = `${LADDER_SEASON_1}/Show (2019) - S01E02 - Pilot - 480p.mp4`;
    expect(await deletedPaths()).toEqual([pilot480]);
    expect((await rungFiles()).map((file) => file.path)).toEqual([PILOT_720]);
    expect((await pendingRungs()).map((rendition) => [rendition.sourceFileId, rendition.rungHeight])).toEqual([[other, 720]]);
    const otherJob480 = (await rungRenditions()).find((rendition) => rendition.sourceFileId === other && rendition.rungHeight === 480)!;
    expect(otherJob480.state).toBe('cancelled');
    expect((await get(otherJob480.jobId))!.status).toBe('cancelled');

    await tick([]);
    expect(await deletedPaths()).toEqual([pilot480, PILOT_720]);
    expect(await rungFiles()).toEqual([]);
    expect(await rungVersions()).toEqual([]);
    expect(await pendingRungs()).toEqual([]);
    for (const fileId of [scanned, original, other]) expect(await get(fileId)).not.toBeNull();
    expect(await stateOf(pilot)).toBe('ready');
  });
});

describe('a Rung unticked and ticked again while a worker makes it', () => {
  async function untickAndRetickWhileLeased(): Promise<{ primary: Id<'files'>; cancelled: LeasedJob }> {
    await tick([720]);
    const primary = await fittingPrimary([pilot]);
    const [cancelled] = await claimRungs();
    await tick([]);
    await tick([720]);
    expect((await pendingRungs()).map((rendition) => rendition.jobId === cancelled!.jobId)).toEqual([true, false]);
    return { primary, cancelled: cancelled! };
  }

  test('the cancelled job’s output is not recorded, nor deleted while the job queued again writes the same path', async () => {
    const { primary, cancelled } = await untickAndRetickWhileLeased();
    await makeRung(cancelled);
    expect(await rungFiles()).toEqual([]);
    expect(await deletedPaths()).toEqual([]);

    await makeRungOf(primary, 720);
    expect((await rungFiles()).map((file) => file.path)).toEqual([PILOT_720]);
    expect(await deletedPaths()).toEqual([]);
  });

  test('the cancelled job’s output kept for the job queued again is deleted when that job fails', async () => {
    const { cancelled } = await untickAndRetickWhileLeased();
    await makeRung(cancelled);
    expect(await deletedPaths()).toEqual([]);

    await failTwice('transcodeFailed', 'ffmpeg exited with code 1');
    expect(await rungFiles()).toEqual([]);
    expect(await deletedPaths()).toEqual([PILOT_720]);
  });

  test('the cancelled job finishing after the new Rung is recorded deletes nothing', async () => {
    const { cancelled } = await untickAndRetickWhileLeased();
    const [requeued] = await claimRungs();
    await makeRung(requeued!);
    await makeRung(cancelled);
    expect((await rungFiles()).map((file) => file.path)).toEqual([PILOT_720]);
    expect(await deletedPaths()).toEqual([]);
  });

  test('a cancelled job’s output that nothing else claims is deleted', async () => {
    await tick([720]);
    await fittingPrimary([pilot]);
    const [cancelled] = await claimRungs();
    await tick([]);
    await makeRung(cancelled!);
    expect(await rungFiles()).toEqual([]);
    expect(await deletedPaths()).toEqual([PILOT_720]);
  });
});

describe('an upgrade', () => {
  test("the old Primary's Rungs go only once the new Primary is visible, with their pending jobs cancelled; the new one queues its own", async () => {
    await tick([720]);
    const old = await fittingPrimary([pilot]);
    await makeRungOf(old, 720);
    await tick([720, 480]);
    const old480 = (await pendingRungs())[0]!;

    const newPath = `${SEASON_1}/Show (2019) - S01E02 - Pilot [Bluray-1080p].mp4`;
    const { fileId: upgrade, versionIds } = await seedFile(t, {
      unitIds: [pilot],
      path: newPath,
      probe: PREPARED_PROBE,
      kind: 'staged',
      fits: true,
      published: false,
    });
    await t.run(async (ctx) => {
      await ctx.db.insert('publications', { unitId: pilot, fileVersionId: versionIds[0]!, generation: 0, target: 'jellyfin', state: 'pending' });
      await publishAt(ctx, upgrade, newPath, { waiting: true }, 'Publishing the upgrade.');
    });
    expect((await rungFiles()).map((file) => file.path)).toEqual([PILOT_720]);
    const oldRung = (await rungFiles())[0]!;
    expect((await get(old480._id))!.state).toBe('pending');

    await w.publishAll();
    await settle();

    expect(await rungFiles()).toEqual([]);
    expect(await deletedPaths()).toContain(PILOT_720);
    const deletion = (await all('jobs')).find((job) => job.idempotencyKey === `deleteLibraryFiles:${oldRung._id}`);
    expect(deletion?.payload).toMatchObject({ paths: [PILOT_720], onlyIfStill: [{ path: PILOT_720, inode: oldRung.inode }] });
    expect((await get(old480._id))!.state).toBe('cancelled');
    expect((await get(old480.jobId))!.status).toBe('cancelled');
    const queued = (await pendingRungs()).map((rendition) => [rendition.sourceFileId, rendition.rungHeight]);
    expect(queued).toHaveLength(2);
    expect(queued).toEqual(
      expect.arrayContaining([
        [upgrade, 480],
        [upgrade, 720],
      ]),
    );
  });

  test('a Rung of a multi-episode Primary goes only when its last Unit lets go of it', async () => {
    await tick([720]);
    const third = await seedUnit(t, workId, 3, 'Second Light');
    const pair = await fittingPrimary([pilot, third]);
    await makeRungOf(pair, 720);
    const [rung] = await rungFiles();
    const { fileId: pilotOwn } = await seedFile(t, { unitIds: [pilot], path: `${SEASON_1}/pilot.mp4`, probe: PREPARED_PROBE, fits: true });
    const { fileId: thirdOwn } = await seedFile(t, { unitIds: [third], path: `${SEASON_1}/third.mp4`, probe: PREPARED_PROBE, fits: true });

    await t.run((ctx) => retireOldVersions(ctx, pilot, pilotOwn));
    expect(await get(rung!._id)).not.toBeNull();
    expect((await rungVersions()).map((version) => version.unitId)).toEqual([third]);
    expect(await deletedPaths()).not.toContain(PILOT_720);

    await t.run((ctx) => retireOldVersions(ctx, third, thirdOwn));
    expect(await get(rung!._id)).toBeNull();
    expect(await deletedPaths()).toContain(PILOT_720);
  });

  test("Cancel preparation cancels the Unit's pending Rungs", async () => {
    await tick([720]);
    await fittingPrimary([pilot]);
    await admin.mutation(api.api.units.cancelPreparation, { unitId: pilot });
    await settle();
    expect(await pendingRungs()).toEqual([]);
    expect((await rungRenditions())[0]!.state).toBe('cancelled');
  });
});

describe('a title change renames the Primary', () => {
  test('its made and queued Rungs go, and new ones are queued from its new name; a stale Rung that finishes later is deleted', async () => {
    await tick([720, 480]);
    const untitled = `${SEASON_1}/Show (2019) - S01E02 [AMZN][WEBDL-1080p][AAC 2.0][h264]-GRP.mp4`;
    const primary = await fittingPrimary([pilot], untitled);
    await makeRungOf(primary, 720);
    const stale = leasedRungs.find((job) => job.payload.class === 'rung' && job.payload.height === 480)!;
    const madePath = (await rungFiles())[0]!.path;

    expect(await t.run((ctx) => unitsRetitled(ctx, [pilot]))).toBe(1);
    const [rename] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId: w.sessionId, class: 'maintenance', max: 1 });
    if (rename?.payload.class !== 'maintenance' || rename.payload.action !== 'renameLibraryFile') throw new Error('no rename job');
    const renamedTo = rename.payload.to;
    await t.mutation(api.jobs.queue.complete, {
      ...worker,
      jobId: rename.jobId,
      leaseEpoch: rename.leaseEpoch,
      result: { class: 'maintenance', action: 'renameLibraryFile', path: renamedTo },
    });
    await settle();

    expect(await rungFiles()).toEqual([]);
    expect(await deletedPaths()).toEqual([madePath]);
    const queued = (await all('jobs')).flatMap((job) =>
      job.payload?.class === 'rung' && job.status === 'queued' ? [[job.payload.sourcePath, job.payload.height, job.payload.outputPath]] : [],
    );
    const base = renamedTo.slice(SEASON_1.length + 1, -'.mp4'.length);
    expect(queued.sort()).toEqual([
      [renamedTo, 480, `${LADDER_SEASON_1}/${base} - 480p.mp4`],
      [renamedTo, 720, `${LADDER_SEASON_1}/${base} - 720p.mp4`],
    ]);

    await makeRung(stale);
    expect(await rungFiles()).toEqual([]);
    expect(await deletedPaths()).toEqual(expect.arrayContaining([madePath, stale.payload.class === 'rung' ? stale.payload.outputPath : '']));
  });
});

describe('deleting a Work', () => {
  test('deletes its Rungs and cancels their pending jobs, even when the library files are kept', async () => {
    await tick([720]);
    const primary = await fittingPrimary([pilot]);
    await makeRungOf(primary, 720);
    await tick([720, 480]);
    const pending480 = (await pendingRungs())[0]!;

    await admin.mutation(api.api.library.deleteWork, { workId, deleteFiles: false });
    await settle();

    const ladderJob = (await all('jobs')).find((job) => job.idempotencyKey === `deleteLibraryFiles:ladder:${workId}`);
    expect(ladderJob?.payload).toMatchObject({ action: 'deleteLibraryFiles', paths: [PILOT_720] });
    expect(await deletedPaths()).toEqual([PILOT_720]);
    expect(await rungFiles()).toEqual([]);
    expect(await rungVersions()).toEqual([]);
    expect((await get(pending480.jobId))?.status ?? 'deleted').not.toBe('queued');
  });
});

describe('a failed Rung', () => {
  test("raises the preparation Issue naming the Rung's height while the Primary still plays; Retry queues it again and making it resolves the Issue", async () => {
    await tick([720]);
    const primary = await fittingPrimary([pilot]);
    await failTwice('transcodeFailed', 'ffmpeg exited with code 1');

    const issue = (await all('issues')).find((row) => row.state === 'open')!;
    expect(issue).toMatchObject({ failureCode: 'transcodeFailed', unitId: pilot, detail: 'Preparing the 720p Rung failed: ffmpeg exited with code 1' });
    expect(await t.run((ctx) => playablePrimary(ctx, pilot))).not.toBeNull();
    expect(await stateOf(pilot)).not.toBe('failed');

    await admin.mutation(api.api.issues.act, { issueId: issue._id, action: 'retryPreparation' });
    await settle();
    const [retry] = await pendingRungs();
    expect(retry).toMatchObject({ sourceFileId: primary, rungHeight: 720, reason: 'retry' });

    await makeRungOf(primary, 720);
    expect((await all('issues')).find((row) => row._id === issue._id)).toMatchObject({ state: 'resolved' });
  });
});
