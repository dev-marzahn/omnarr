import { runToCompletion } from '@convex-dev/migrations';
import migrationsComponent from '@convex-dev/migrations/test';
import { DEFAULT_DEVICES, PROTOCOL_VERSION } from '@omnarr/contracts';
import { createNewznabHandler } from '@omnarr/e2e/fakes/newznab';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, components, internal } from '../convex/_generated/api';
import { unitsRetitled } from '../convex/library/naming';
import { start } from '../convex/pipeline/preparation';
import { MKV_PROBE, PREPARED_PROBE, preparedResult, SEASON_1, seedFile, seedShow, seedUnit, WEBDL_PATH, WEBDL_PROBE } from './fakePrepare';
import { fakeWorker, FITTING_PROBE } from './fakeWorker';
import { pipelineHarness, release } from './harness';
import { asAdmin, drainPool, INDEXER_KEY, seedLibraries, setup, useFetchFakes, useMetadataFakes, worker } from './setup';

describe('playable when the Primary is in place and probed', () => {
  const h = pipelineHarness();
  const EP1_720 = 'Harbour.Lights.S01E01.720p.WEB-DL.AAC2.0.H.264-GRPB';
  const EP1_1080 = 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB';

  test('import: a fitting file becomes ready and sets firstPlayableAt with no publish job', async () => {
    await h.indexer([release('ep1', EP1_1080)]);
    const w = await h.worker();
    const workId = await h.subscribe();
    const e1 = await h.unit(workId, 1, 1);

    await w.submitAll();
    await h.settle();
    const dl = (await h.all('downloads')).find((d) => d.state === 'active')!;
    await w.completed(dl._id);
    await h.settle();
    await w.importAll({ probe: FITTING_PROBE, files: () => [{ relPath: `${EP1_1080}.mp4`, sizeBytes: 1_000_000 }] });
    await h.settle();

    const unit = (await h.get(e1._id))!;
    expect(unit.derivedState).toBe('ready');
    expect(unit.firstPlayableAt).toBeTypeOf('number');
    expect((await h.all('jobs')).filter((j) => j.class === 'publish')).toEqual([]);
  });

  test('preparation: a prepared output becomes Primary, ready, and sets firstPlayableAt', async () => {
    const t = setup();
    const libraries = await seedLibraries(t);
    const workId = await seedShow(t, libraries);
    const unitId = await seedUnit(t, workId, 1, 'Pilot');
    const { fileId } = await seedFile(t, { unitIds: [unitId], probe: WEBDL_PROBE, fits: false });
    await t.run(async (ctx) => {
      await ctx.db.patch(unitId, { firstPlayableAt: undefined });
      await start(ctx, fileId, 'import');
    });

    const w = await fakeWorker(t);
    const [job] = await w.claim('prepare');
    if (job?.payload.class !== 'prepare') throw new Error('expected prepare job');
    await w.complete(job, preparedResult(job.payload, { probe: PREPARED_PROBE }));

    const unit = (await t.run((ctx) => ctx.db.get(unitId)))!;
    expect(unit.derivedState).toBe('ready');
    expect(unit.firstPlayableAt).toBeTypeOf('number');
    expect((await t.run((ctx) => ctx.db.query('jobs').collect())).filter((j) => j.class === 'publish')).toEqual([]);
  });

  test('restore: restoring a kept original makes it Primary and sets firstPlayableAt', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const admin = await asAdmin(t, 30 * 86_400_000);
      const libraries = await seedLibraries(t);
      await admin.mutation(api.api.playback.update, {
        libraryId: libraries.series,
        draft: { mode: 'devices', devices: DEFAULT_DEVICES, keepOriginal: true, rungs: [] },
      });
      await drainPool(t);
      const workId = await seedShow(t, libraries);
      const unitId = await seedUnit(t, workId, 1, 'Pilot');
      const { fileId } = await seedFile(t, { unitIds: [unitId], probe: MKV_PROBE, fits: false });
      await t.run((ctx) => start(ctx, fileId, 'import'));

      const w = await fakeWorker(t);
      const [prep] = await w.claim('prepare');
      if (prep?.payload.class !== 'prepare') throw new Error('expected prepare job');
      await w.complete(prep, preparedResult(prep.payload, { probe: PREPARED_PROBE }));

      await t.run((ctx) => ctx.db.patch(unitId, { firstPlayableAt: undefined }));
      const profile = await t.run(async (ctx) => {
        const lib = (await ctx.db.get(libraries.series))!;
        return (await ctx.db.get(lib.playbackProfileId))!;
      });
      await admin.mutation(api.api.playback.update, {
        libraryId: libraries.series,
        draft: {
          mode: 'custom',
          keepOriginal: true,
          rungs: [],
          target: { ...profile.target!, containers: ['mp4', 'mkv'] },
        },
      });
      await drainPool(t);
      const [restore] = await w.claim('prepare');
      if (restore?.payload.class !== 'prepare') throw new Error('expected restore job');
      await w.complete(restore, {
        class: 'prepare',
        noChange: false,
        restored: true,
        outputPath: WEBDL_PATH,
        sizeBytes: 1_500_000_000,
        inode: '2049:9003',
        probe: MKV_PROBE,
        encoder: 'copy',
        steps: [],
        sidecars: [],
        droppedTracks: [],
        sourceRemoved: true,
      });

      const unit = (await t.run((ctx) => ctx.db.get(unitId)))!;
      expect(unit.derivedState).toBe('ready');
      expect(unit.firstPlayableAt).toBeTypeOf('number');
      expect((await t.run((ctx) => ctx.db.query('jobs').collect())).filter((j) => j.class === 'publish')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('upgrade: a better release replaces and retires the old Primary while keeping the Unit ready', async () => {
    await h.indexer([release('ep1-720', EP1_720)]);
    const w = await h.worker();
    const workId = await h.subscribe();
    const e1 = await h.unit(workId, 1, 1);

    await w.submitAll();
    await h.settle();
    const dl1 = (await h.all('downloads')).find((d) => d.state === 'active')!;
    await w.completed(dl1._id);
    await h.settle();
    await w.importAll({ probe: FITTING_PROBE, files: () => [{ relPath: `${EP1_720}.mp4`, sizeBytes: 1_000_000 }] });
    await h.settle();

    const firstUnit = (await h.get(e1._id))!;
    const [firstFile] = await h.all('files');
    expect(firstUnit.derivedState).toBe('ready');
    expect(firstUnit.firstPlayableAt).toBeTypeOf('number');

    h.fake = createNewznabHandler({ apiKey: INDEXER_KEY, items: [release('ep1-1080', EP1_1080)] });
    useFetchFakes({ indexers: { 'indexer.fake': h.fake.handle } });
    await h.admin.mutation(api.api.units.searchNow, { unitIds: [e1._id] });
    await h.settle();
    await w.submitAll();
    await h.settle();
    const dl2 = (await h.all('downloads')).find((d) => d.state === 'active')!;
    await w.completed(dl2._id);
    await h.settle();
    await w.importAll({ probe: FITTING_PROBE, files: () => [{ relPath: `${EP1_1080}.mp4`, sizeBytes: 2_000_000 }] });
    await h.settle();

    const upgradedUnit = (await h.get(e1._id))!;
    expect(upgradedUnit.derivedState).toBe('ready');
    expect(upgradedUnit.firstPlayableAt).toBe(firstUnit.firstPlayableAt);
    expect(await h.get(firstFile!._id)).toBeNull();
    const deletes = (await h.all('jobs')).filter((j) => j.payload?.class === 'maintenance' && j.payload.action === 'deleteLibraryFiles');
    expect(deletes.flatMap((j) => (j.payload as { paths: string[] }).paths)).toContain(firstFile!.path);
  });

  test('scan: importing a scanned folder marks the Unit playable and sets firstPlayableAt', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const admin = await asAdmin(t, 30 * 86_400_000);
      const libraries = await seedLibraries(t);
      useMetadataFakes();
      const w = await fakeWorker(t);
      const { scanRunId } = await admin.mutation(api.api.scan.start, { trigger: 'manual' });
      const [job] = await w.claim('maintenance');
      const path = '/data/library/series/Old Show (2015)/Season 1/Old Show - S01E01 - Pilot.mp4';
      const entry = { path, sizeBytes: 1_000_000, inode: '2049:7001' };
      await t.mutation(api.scan.report.recordProbes, {
        ...worker,
        jobId: job!.jobId,
        leaseEpoch: job!.leaseEpoch,
        scanRunId,
        probes: [{ ...entry, probe: FITTING_PROBE }],
      });
      await w.complete(job!, { class: 'maintenance', action: 'scanLibrary', found: 1, untracked: 1 });
      await drainPool(t);
      const imported = await admin.action(api.api.scan.import, {
        scanRunId,
        folders: [{ libraryId: libraries.series, folder: 'Old Show (2015)' }],
        releaseProfileId: libraries.releaseProfileId,
        monitor: false,
      });
      expect(imported).toEqual({ imported: 1, works: 1, failed: [] });
      await drainPool(t);

      const units = await t.run((ctx) => ctx.db.query('units').collect());
      const ep1 = units.find((u) => u.tmdbSeason === 1 && u.tmdbEpisode === 1)!;
      expect(ep1.derivedState).toBe('ready');
      expect(ep1.firstPlayableAt).toBeTypeOf('number');
      expect((await t.run((ctx) => ctx.db.query('jobs').collect())).filter((j) => j.class === 'publish')).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  test('move: completing moveLibraryFile from a scan keeps the file Primary at its library path with firstPlayableAt', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const admin = await asAdmin(t, 30 * 86_400_000);
      const libraries = await seedLibraries(t);
      useMetadataFakes();
      const w = await fakeWorker(t);
      const { scanRunId } = await admin.mutation(api.api.scan.start, { trigger: 'manual' });
      const [scanJob] = await w.claim('maintenance');
      const scannedPath = '/data/library/series/Star Lantern (2022)/Star Lantern - 013.mp4';
      const entry = { path: scannedPath, sizeBytes: 1_000_000, inode: '2049:7002' };
      await t.mutation(api.scan.report.recordProbes, {
        ...worker,
        jobId: scanJob!.jobId,
        leaseEpoch: scanJob!.leaseEpoch,
        scanRunId,
        probes: [{ ...entry, probe: FITTING_PROBE }],
      });
      await w.complete(scanJob!, { class: 'maintenance', action: 'scanLibrary', found: 1, untracked: 1 });
      await drainPool(t);
      await admin.action(api.api.scan.import, {
        scanRunId,
        folders: [{ libraryId: libraries.series, folder: 'Star Lantern (2022)' }],
        releaseProfileId: libraries.releaseProfileId,
        monitor: false,
      });
      await drainPool(t);

      const moveJobs = await w.claim('maintenance', 5);
      const move = moveJobs.find((j) => j.payload.class === 'maintenance' && j.payload.action === 'moveLibraryFile')!;
      const movedPath = '/data/library/series/Star Lantern (2022) [tmdbid-900002]/Season 02/Star Lantern (2022) - S02E01 - Episode 1.mp4';
      await w.complete(move, { class: 'maintenance', action: 'moveLibraryFile', path: movedPath, sidecars: [] });

      const units = await t.run((ctx) => ctx.db.query('units').collect());
      const ep = units.find((u) => u.tmdbSeason === 2 && u.tmdbEpisode === 1)!;
      const files = await t.run((ctx) => ctx.db.query('files').collect());
      expect(files.find((f) => f.path === movedPath)).toBeDefined();
      expect(ep.derivedState).toBe('ready');
      expect(ep.firstPlayableAt).toBeTypeOf('number');
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  test('rename: completing renameLibraryFile keeps the file Primary, playable, and sets firstPlayableAt', async () => {
    const t = setup();
    const libraries = await seedLibraries(t);
    const workId = await seedShow(t, libraries);
    const unitId = await seedUnit(t, workId, 2, 'Episode 2');
    const untitled = `${SEASON_1}/Show (2019) - S01E02 [AMZN][WEBDL-1080p][EAC3 5.1][h264]-GRP.mkv`;
    await seedFile(t, { unitIds: [unitId], path: untitled, probe: WEBDL_PROBE, fits: false });
    await t.run(async (ctx) => {
      await ctx.db.patch(unitId, { title: 'Pilot', firstPlayableAt: undefined });
      await unitsRetitled(ctx, [unitId]);
    });

    const w = await fakeWorker(t);
    const [job] = await w.claim('maintenance');
    await w.complete(job!, { class: 'maintenance', action: 'renameLibraryFile', path: WEBDL_PATH });

    const unit = (await t.run((ctx) => ctx.db.get(unitId)))!;
    expect(unit.derivedState).toBe('notInTargetFormat');
    expect(unit.firstPlayableAt).toBeTypeOf('number');
  });
  test('non-upgrade pack: an also-contained Unit that already has a playable Primary keeps it', async () => {
    const E3_NAME = 'Harbour.Lights.S01E03.1080p.WEB-DL.AAC2.0.H.264-GRPB';
    const PAIR_NAME = 'Harbour.Lights.S01E02-E03.1080p.WEB-DL.AAC2.0.H.264-GRPB';
    await h.indexer([release('ep3', E3_NAME)]);
    const w = await h.worker();
    const workId = await h.subscribe();
    const e2 = await h.unit(workId, 1, 2);
    const e3 = await h.unit(workId, 1, 3);

    await w.submitAll();
    await h.settle();
    const dl1 = (await h.all('downloads')).find((d) => d.state === 'active')!;
    await w.completed(dl1._id);
    await h.settle();
    await w.importAll({ probe: FITTING_PROBE, files: () => [{ relPath: `${E3_NAME}.mp4`, sizeBytes: 1_000_000 }] });
    await h.settle();
    const [e3Original] = await h.all('files');

    h.fake = createNewznabHandler({ apiKey: INDEXER_KEY, items: [release('pair', PAIR_NAME)] });
    useFetchFakes({ indexers: { 'indexer.fake': h.fake.handle } });
    await h.admin.mutation(api.api.units.searchNow, { unitIds: [e2._id] });
    await h.settle();
    await w.submitAll();
    await h.settle();
    const dl2 = (await h.all('downloads')).find((d) => d.state === 'active')!;
    await w.completed(dl2._id);
    await h.settle();
    await w.importAll({ probe: FITTING_PROBE, files: () => [{ relPath: `${PAIR_NAME}.mp4`, sizeBytes: 2_000_000 }] });
    await h.settle();

    expect(await h.get(e3Original!._id)).not.toBeNull();
    expect((await h.get(e2._id))!.derivedState).toBe('ready');
    expect((await h.get(e3._id))!.derivedState).toBe('ready');
    const deletes = (await h.all('jobs')).filter((j) => j.payload?.class === 'maintenance' && j.payload.action === 'deleteLibraryFiles');
    expect(deletes).toEqual([]);
  });
});

describe('migrations clearing Jellyfin publish state', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('0010-0014 clear publications, jellyfinItemRef, publish jobs, and Jellyfin issues idempotently while keeping files, originals, Rungs, and watchStates', async () => {
    const t = setup();
    migrationsComponent.register(t);
    const libraries = await seedLibraries(t);
    const workId = await seedShow(t, libraries);
    const unitWithOriginals = await seedUnit(t, workId, 1, 'Pilot');
    const unitWithStaged = await seedUnit(t, workId, 2, 'Second');

    const seeded = await t.run(async (ctx) => {
      await ctx.db.patch(workId, { jellyfinItemRef: 'jf-series-1' });
      const profileId = (await ctx.db.get(libraries.series))!.playbackProfileId;

      const primaryFileId = await ctx.db.insert('files', {
        path: `${SEASON_1}/Show (2019) - S01E01 - Pilot.mp4`,
        sizeBytes: 1_500_000,
        inode: '2049:101',
        probe: PREPARED_PROBE,
        origin: 'prepared',
        role: 'source',
      });
      await ctx.db.insert('fileUnits', { fileId: primaryFileId, unitId: unitWithOriginals });
      const primaryVersionId = await ctx.db.insert('fileVersions', {
        unitId: unitWithOriginals,
        fileId: primaryFileId,
        kind: 'primary',
        playbackProfileId: profileId,
        fits: true,
      });

      const originalFileId = await ctx.db.insert('files', {
        path: `${SEASON_1}/Show (2019) - S01E01 - Pilot.mkv`,
        sizeBytes: 2_500_000,
        inode: '2049:102',
        probe: WEBDL_PROBE,
        origin: 'download',
        role: 'source',
      });
      await ctx.db.insert('fileUnits', { fileId: originalFileId, unitId: unitWithOriginals });
      const originalVersionId = await ctx.db.insert('fileVersions', {
        unitId: unitWithOriginals,
        fileId: originalFileId,
        kind: 'original',
        playbackProfileId: profileId,
        fits: false,
      });

      const rungFileId = await ctx.db.insert('files', {
        path: `${SEASON_1}/Show (2019) - S01E01 - Pilot.720p.mp4`,
        sizeBytes: 800_000,
        inode: '2049:103',
        probe: PREPARED_PROBE,
        origin: 'prepared',
        role: 'rendition',
      });
      const rungJobId = await ctx.db.insert('jobs', {
        class: 'rung',
        status: 'done',
        attempt: 1,
        maxAttempts: 3,
        leaseEpoch: 1,
        idempotencyKey: `rung:${primaryFileId}:720`,
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });
      const rungId = await ctx.db.insert('renditions', {
        sourceFileId: primaryFileId,
        jobId: rungJobId,
        playbackProfileId: profileId,
        steps: ['video'],
        reason: 'import',
        rungHeight: 720,
        state: 'done',
        outputFileId: rungFileId,
      });

      const watchStateId = await ctx.db.insert('watchStates', {
        viewerId: 'viewer-1',
        unitId: unitWithOriginals,
        positionSeconds: 420,
        watched: false,
        updatedAt: 1_700_000_000_000,
      });

      const pub1 = await ctx.db.insert('publications', {
        unitId: unitWithOriginals,
        fileVersionId: primaryVersionId,
        generation: 1,
        target: 'jellyfin',
        targetItemRef: 'jf-ep-1',
        state: 'visible',
      });

      const oldPrimaryFileId = await ctx.db.insert('files', {
        path: `${SEASON_1}/Show (2019) - S01E02 - Second 720p.mp4`,
        sizeBytes: 900_000,
        inode: '2049:105',
        probe: PREPARED_PROBE,
        origin: 'download',
        role: 'source',
      });
      await ctx.db.insert('fileUnits', { fileId: oldPrimaryFileId, unitId: unitWithStaged });
      await ctx.db.insert('fileVersions', {
        unitId: unitWithStaged,
        fileId: oldPrimaryFileId,
        kind: 'primary',
        playbackProfileId: profileId,
        fits: true,
      });
      await ctx.db.patch(profileId, { rungs: [720] });

      const stagedFileId = await ctx.db.insert('files', {
        path: `${SEASON_1}/Show (2019) - S01E02 - Second.mp4`,
        sizeBytes: 1_400_000,
        inode: '2049:104',
        probe: PREPARED_PROBE,
        origin: 'download',
        role: 'source',
      });
      await ctx.db.insert('fileUnits', { fileId: stagedFileId, unitId: unitWithStaged });
      const stagedVersionId = await ctx.db.insert('fileVersions', {
        unitId: unitWithStaged,
        fileId: stagedFileId,
        kind: 'staged',
        playbackProfileId: profileId,
        fits: true,
      });
      const pub2 = await ctx.db.insert('publications', {
        unitId: unitWithStaged,
        fileVersionId: stagedVersionId,
        generation: 1,
        target: 'jellyfin',
        state: 'pending',
      });

      const queuedPublishId = await ctx.db.insert('jobs', {
        class: 'publish',
        status: 'queued',
        payload: {
          class: 'publish',
          publicationIds: [pub2],
          workFolderPath: '/data/library/series/Show (2019) [tmdbid-123]',
          items: [{ publicationId: pub2, path: `${SEASON_1}/Show (2019) - S01E02 - Second.mp4` }],
          library: { libraryId: libraries.series, root: '/data/library/series', kind: 'series' },
        },
        attempt: 0,
        maxAttempts: 5,
        leaseEpoch: 0,
        idempotencyKey: `publish:${pub2}`,
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });
      const waitingPublishId = await ctx.db.insert('jobs', {
        class: 'publish',
        status: 'waiting',
        payload: {
          class: 'publish',
          publicationIds: [pub1],
          workFolderPath: '/data/library/series/Show (2019) [tmdbid-123]',
          items: [{ publicationId: pub1, path: `${SEASON_1}/Show (2019) - S01E01 - Pilot.mp4` }],
          library: { libraryId: libraries.series, root: '/data/library/series', kind: 'series' },
        },
        attempt: 1,
        maxAttempts: 5,
        leaseEpoch: 1,
        idempotencyKey: `publish:${pub1}`,
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });
      const donePublishId = await ctx.db.insert('jobs', {
        class: 'publish',
        status: 'done',
        attempt: 1,
        maxAttempts: 5,
        leaseEpoch: 1,
        idempotencyKey: 'publish:ended',
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });
      await ctx.db.insert('jobProgress', { jobId: queuedPublishId, fraction: 0.5, detail: 'refreshing', updatedAt: Date.now() });

      const misreadIssueId = await ctx.db.insert('issues', {
        scope: 'unit',
        unitId: unitWithOriginals,
        failureCode: 'jellyfinMisread',
        class: 'system',
        state: 'open',
        fixActions: ['moveToLibraryNaming'],
        detail: 'Jellyfin misread this file',
      });
      const unavailIssueId = await ctx.db.insert('issues', {
        scope: 'unit',
        unitId: unitWithStaged,
        failureCode: 'jellyfinUnavailable',
        class: 'transient',
        state: 'open',
        fixActions: ['retryNow'],
        detail: 'Jellyfin unreachable',
      });
      const unrelatedIssueId = await ctx.db.insert('issues', {
        scope: 'unit',
        unitId: unitWithOriginals,
        failureCode: 'fileMissing',
        class: 'system',
        state: 'open',
        fixActions: ['searchAndPick'],
        detail: 'File missing',
      });

      return {
        primaryFileId,
        originalFileId,
        rungFileId,
        oldPrimaryFileId,
        stagedFileId,
        primaryVersionId,
        originalVersionId,
        stagedVersionId,
        rungId,
        watchStateId,
        queuedPublishId,
        waitingPublishId,
        donePublishId,
        misreadIssueId,
        unavailIssueId,
        unrelatedIssueId,
      };
    });

    const runMigrations = async () => {
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0010_clear_publications'].default));
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0011_clear_work_jellyfin_ref'].default));
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0012_cancel_publish_jobs'].default));
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0013_resolve_jellyfin_publish_issues'].default));
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0014_recompute_unit_playable_state'].default));
    };

    const snapshot = () =>
      t.run(async (ctx) => ({
        publications: await ctx.db.query('publications').collect(),
        work: await ctx.db.get(workId),
        publishJobs: (await ctx.db.query('jobs').collect()).filter((j) => j.class === 'publish'),
        deleteJobs: (await ctx.db.query('jobs').collect())
          .filter((j) => j.payload?.class === 'maintenance' && j.payload.action === 'deleteLibraryFiles')
          .flatMap((j) => (j.payload as { paths: string[] }).paths),
        stagedRungs: (await ctx.db.query('renditions').collect()).filter((r) => r.sourceFileId === seeded.stagedFileId),
        jobProgress: await ctx.db.query('jobProgress').collect(),
        misreadIssue: await ctx.db.get(seeded.misreadIssueId),
        unavailIssue: await ctx.db.get(seeded.unavailIssueId),
        unrelatedIssue: await ctx.db.get(seeded.unrelatedIssueId),
        stagedVersion: await ctx.db.get(seeded.stagedVersionId),
        unit2Versions: await ctx.db
          .query('fileVersions')
          .withIndex('by_unit', (q) => q.eq('unitId', unitWithStaged))
          .collect(),
        oldPrimaryFile: await ctx.db.get(seeded.oldPrimaryFileId),
        primaryVersion: await ctx.db.get(seeded.primaryVersionId),
        originalVersion: await ctx.db.get(seeded.originalVersionId),
        files: await Promise.all([
          ctx.db.get(seeded.primaryFileId),
          ctx.db.get(seeded.originalFileId),
          ctx.db.get(seeded.rungFileId),
          ctx.db.get(seeded.stagedFileId),
        ]),
        rung: await ctx.db.get(seeded.rungId),
        watchState: await ctx.db.get(seeded.watchStateId),
        unit1: await ctx.db.get(unitWithOriginals),
        unit2: await ctx.db.get(unitWithStaged),
      }));

    await runMigrations();
    const afterFirst = await snapshot();

    expect(afterFirst.publications).toEqual([]);
    expect(afterFirst.work!.jellyfinItemRef).toBeUndefined();
    expect(afterFirst.publishJobs).toEqual([]);
    expect(afterFirst.jobProgress).toEqual([]);
    expect(afterFirst.misreadIssue).toMatchObject({ state: 'resolved', detail: 'Jellyfin misread this file — Jellyfin was removed' });
    expect(afterFirst.unavailIssue).toMatchObject({ state: 'resolved', detail: 'Jellyfin unreachable — Jellyfin was removed' });
    expect(afterFirst.unrelatedIssue!.state).toBe('open');
    expect(afterFirst.stagedVersion!.kind).toBe('primary');
    expect(afterFirst.unit2Versions.map((v) => [v.kind, v.fileId])).toEqual([['primary', seeded.stagedFileId]]);
    expect(afterFirst.oldPrimaryFile).toBeNull();
    expect(afterFirst.deleteJobs).toContain(`${SEASON_1}/Show (2019) - S01E02 - Second 720p.mp4`);
    expect(afterFirst.stagedRungs).toHaveLength(1);
    expect(afterFirst.primaryVersion!.kind).toBe('primary');
    expect(afterFirst.originalVersion!.kind).toBe('original');
    expect(afterFirst.files.every((f) => f !== null)).toBe(true);
    expect(afterFirst.rung).toMatchObject({ state: 'done', outputFileId: seeded.rungFileId, rungHeight: 720 });
    expect(afterFirst.watchState).toMatchObject({ viewerId: 'viewer-1', positionSeconds: 420, watched: false });
    expect(afterFirst.unit1).toMatchObject({ derivedState: 'ready' });
    expect(afterFirst.unit1!.firstPlayableAt).toBeTypeOf('number');
    expect(afterFirst.unit2).toMatchObject({ derivedState: 'ready' });
    expect(afterFirst.unit2!.firstPlayableAt).toBeTypeOf('number');

    await runMigrations();
    const afterSecond = await snapshot();
    expect(afterSecond).toEqual(afterFirst);
  });
});
