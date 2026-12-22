import type { ProbeSummary, WatchImportBatchItem } from '@omnarr/contracts';
import { beforeEach, describe, expect, test } from 'vite-plus/test';

import { api } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { seedFile, seedShow, seedUnit, settleUnitStates } from './fakePrepare';
import { capabilities, seedLibraries, setup, signedIn, worker, type Backend, type Libraries } from './setup';

const PROBE_1000S: ProbeSummary = {
  container: 'matroska',
  durationMs: 1_000_000,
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
  ],
};

const PROBE_NO_DURATION: ProbeSummary = {
  container: 'matroska',
  streams: PROBE_1000S.streams,
};

let t: Backend;
let libraries: Libraries;
let sessionId: Id<'workerSessions'>;
let admin: Awaited<ReturnType<typeof signedIn>>;
let anna: Awaited<ReturnType<typeof signedIn>>;
let ben: Awaited<ReturnType<typeof signedIn>>;

async function completeInspect(users: { id: string; username: string; isAdmin: boolean; resumeCount: number; watchedCount: number }[]) {
  await admin.as.mutation(api.api.watchImport.refresh, {});
  const [leased] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'watchImport', max: 1 });
  expect(leased?.payload).toEqual({ class: 'watchImport', action: 'inspect' });
  await t.mutation(api.jobs.queue.complete, {
    ...worker,
    jobId: leased!.jobId,
    leaseEpoch: leased!.leaseEpoch,
    result: {
      class: 'watchImport',
      action: 'inspect',
      result: { outcome: 'ready', lastModifiedAt: 1_700_000_000_000, users },
    },
  });
}

async function runImport(mapping: Record<string, string | null>, items: WatchImportBatchItem[]) {
  const started = await admin.as.mutation(api.api.watchImport.start, { mapping });
  if ('error' in started) throw new Error(`start refused: ${started.error}`);
  const [leased] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'watchImport', max: 1 });
  expect(leased?.jobId).toBe(started.jobId);
  await t.mutation(api.watchImport.apply.applyBatch, {
    ...worker,
    jobId: leased!.jobId,
    leaseEpoch: leased!.leaseEpoch,
    total: items.length,
    processed: items.length,
    items,
  });
  await t.mutation(api.jobs.queue.complete, {
    ...worker,
    jobId: leased!.jobId,
    leaseEpoch: leased!.leaseEpoch,
    result: { class: 'watchImport', action: 'import', result: { outcome: 'done', total: items.length } },
  });
  return started.jobId;
}

beforeEach(async () => {
  t = setup();
  libraries = await seedLibraries(t);
  const connected = await t.mutation(api.jobs.worker.connect, { ...worker, workerId: 'w1', capabilities });
  if (!connected.accepted) throw new Error('worker connect rejected');
  sessionId = connected.sessionId;
  admin = await signedIn(t, 'admin', 'owner');
  anna = await signedIn(t, 'viewer', 'Anna');
  ben = await signedIn(t, 'viewer', 'Ben');
});

describe('watchImport backend API and rules', () => {
  test('only Admins can call watchImport queries and mutations; Viewers are rejected', async () => {
    await expect(anna.as.query(api.api.watchImport.users, {})).rejects.toThrow(/unauthorized/);
    await expect(anna.as.query(api.api.watchImport.status, {})).rejects.toThrow(/unauthorized/);
    await expect(anna.as.mutation(api.api.watchImport.saveMapping, { mapping: {} })).rejects.toThrow(/unauthorized/);
    await expect(anna.as.mutation(api.api.watchImport.start, { mapping: {} })).rejects.toThrow(/unauthorized/);
    await expect(anna.as.mutation(api.api.watchImport.refresh, {})).rejects.toThrow(/unauthorized/);
    await expect(anna.as.mutation(api.api.watchImport.dismiss, {})).rejects.toThrow(/unauthorized/);
  });

  test('lists Jellyfin users with suggested Viewers, persists mapping, and falls back when a Viewer is deleted', async () => {
    await completeInspect([
      { id: 'jf-root', username: 'jellyfin-admin', isAdmin: true, resumeCount: 1, watchedCount: 2 },
      { id: 'jf-anna', username: '  anna ', isAdmin: false, resumeCount: 3, watchedCount: 4 },
      { id: 'jf-guest', username: 'Guest', isAdmin: false, resumeCount: 1, watchedCount: 0 },
      { id: 'jf-empty', username: 'Empty', isAdmin: false, resumeCount: 0, watchedCount: 0 },
    ]);

    const initial = await admin.as.query(api.api.watchImport.users, {});
    expect(initial.available).toBe(true);
    expect(initial.viewers[0]!.role).toBe('admin');
    expect(initial.users).toEqual([
      {
        id: 'jf-root',
        username: 'jellyfin-admin',
        isAdmin: true,
        resumeCount: 1,
        watchedCount: 2,
        suggestedViewerId: admin.id,
        mappedViewerId: admin.id,
        usingSuggestion: true,
      },
      {
        id: 'jf-anna',
        username: '  anna ',
        isAdmin: false,
        resumeCount: 3,
        watchedCount: 4,
        suggestedViewerId: anna.id,
        mappedViewerId: anna.id,
        usingSuggestion: true,
      },
      {
        id: 'jf-guest',
        username: 'Guest',
        isAdmin: false,
        resumeCount: 1,
        watchedCount: 0,
        suggestedViewerId: null,
        mappedViewerId: null,
        usingSuggestion: false,
      },
      {
        id: 'jf-empty',
        username: 'Empty',
        isAdmin: false,
        resumeCount: 0,
        watchedCount: 0,
        suggestedViewerId: null,
        mappedViewerId: null,
        usingSuggestion: false,
      },
    ]);

    await admin.as.mutation(api.api.watchImport.saveMapping, { mapping: { 'jf-guest': ben.id, 'jf-anna': null } });
    const afterSave = await admin.as.query(api.api.watchImport.users, {});
    expect(afterSave.users.find((u) => u.id === 'jf-guest')).toMatchObject({ mappedViewerId: ben.id, usingSuggestion: false });
    expect(afterSave.users.find((u) => u.id === 'jf-anna')).toMatchObject({ mappedViewerId: null, usingSuggestion: false });

    await admin.as.mutation(api.api.viewers.remove, { id: ben.id });
    const afterDelete = await admin.as.query(api.api.watchImport.users, {});
    expect(afterDelete.users.find((u) => u.id === 'jf-guest')).toMatchObject({ mappedViewerId: null, usingSuggestion: false });
  });

  test('matches by file path, multi-episode file, and external IDs, and reports all five unmatched reasons', async () => {
    const showId = await seedShow(t, libraries, { title: 'Harbor Lights' });
    const ep1 = await seedUnit(t, showId, 1, 'First Watch', 1);
    const ep2 = await seedUnit(t, showId, 2, 'Second Tide', 1);
    const ep3 = await seedUnit(t, showId, 3, 'Double A', 1);
    const ep4 = await seedUnit(t, showId, 4, 'Double B', 1);
    const epNoFile = await seedUnit(t, showId, 5, 'Missing File', 1);

    const pathEp1 = '/data/library/series/Harbor Lights/Season 01/S01E01.mkv';
    const pathEp2Upgraded = '/data/library/series/Harbor Lights/Season 01/S01E02.2160p.mkv';
    const pathMulti = '/data/library/series/Harbor Lights/Season 01/S01E03-E04.mkv';

    await seedFile(t, { unitIds: [ep1], path: pathEp1, probe: PROBE_1000S });
    await seedFile(t, { unitIds: [ep2], path: pathEp2Upgraded, probe: PROBE_1000S });
    await seedFile(t, { unitIds: [ep3, ep4], path: pathMulti, probe: PROBE_1000S });
    await t.run(async (ctx) => {
      await ctx.db.insert('externalIds', { workId: showId, provider: 'tmdb', value: '9001' });
    });
    await settleUnitStates(t);

    await completeInspect([{ id: 'jf-anna', username: 'Anna', isAdmin: false, resumeCount: 4, watchedCount: 4 }]);

    const t1 = Date.UTC(2026, 0, 10, 12, 0, 0);
    await runImport({ 'jf-anna': anna.id }, [
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Harbor Lights — First Watch',
        season: 1,
        episode: 1,
        path: pathEp1,
        fileExists: true,
        positionSeconds: 300,
        watched: false,
        lastPlayedAt: t1,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Harbor Lights — Second Tide',
        season: 1,
        episode: 2,
        path: '/data/library/series/Harbor Lights/Season 01/S01E02.old.mkv',
        fileExists: false,
        tmdbId: '9001',
        positionSeconds: 0,
        watched: true,
        lastPlayedAt: t1,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Harbor Lights — Double',
        season: 1,
        episode: 3,
        path: pathMulti,
        fileExists: true,
        positionSeconds: 500,
        watched: false,
        lastPlayedAt: t1,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'movie',
        title: 'Untracked Film',
        path: '/data/library/movies/Untracked/Untracked.mkv',
        fileExists: true,
        positionSeconds: 0,
        watched: true,
        lastPlayedAt: t1,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'movie',
        title: 'Deleted Movie',
        path: '/data/library/movies/Deleted/Deleted.mkv',
        fileExists: false,
        tmdbId: '77777',
        positionSeconds: 0,
        watched: true,
        lastPlayedAt: t1,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'movie',
        title: 'Unidentified Clip',
        path: '/data/library/movies/Gone/Gone.mkv',
        fileExists: false,
        positionSeconds: 0,
        watched: true,
        lastPlayedAt: t1,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Harbor Lights — Missing Ep',
        season: 1,
        episode: 99,
        fileExists: false,
        tmdbId: '9001',
        positionSeconds: 0,
        watched: true,
        lastPlayedAt: t1,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Harbor Lights — Missing File',
        season: 1,
        episode: 5,
        fileExists: false,
        tmdbId: '9001',
        positionSeconds: 120,
        watched: false,
        lastPlayedAt: t1,
      },
    ]);

    const status = await admin.as.query(api.api.watchImport.status, {});
    expect(status.run?.state).toBe('done');
    expect(status.run?.viewers).toEqual([{ viewerId: anna.id, resumeImported: 3, watchedImported: 1, keptOmnarr: 0 }]);
    expect(status.run?.unmatchedTotal).toBe(5);
    expect(status.run?.unmatched.map((item) => [item.title, item.reason])).toEqual([
      ['Untracked Film', 'notInLibrary'],
      ['Deleted Movie', 'titleDeleted'],
      ['Unidentified Clip', 'unidentified'],
      ['Harbor Lights — Missing Ep', 'episodeNotInOmnarr'],
      ['Harbor Lights — Missing File', 'noFile'],
    ]);

    const states = await t.run((ctx) =>
      ctx.db
        .query('watchStates')
        .withIndex('by_viewer_unit', (q) => q.eq('viewerId', anna.id))
        .collect(),
    );
    const byUnit = new Map(states.map((row) => [row.unitId, row]));
    expect(byUnit.get(ep1)).toMatchObject({ positionSeconds: 300, watched: false, updatedAt: t1 });
    expect(byUnit.get(ep2)).toMatchObject({ positionSeconds: 0, watched: true, updatedAt: t1 });
    expect(byUnit.get(ep3)).toMatchObject({ positionSeconds: 500, watched: false, updatedAt: t1 });
    expect(byUnit.get(ep4)).toMatchObject({ positionSeconds: 500, watched: false, updatedAt: t1 });
    expect(byUnit.has(epNoFile)).toBe(false);
  });

  test('applies conflict rules, ties, 90% and unknown duration rules, preserves Jellyfin dates, never deletes, and is idempotent on re-run', async () => {
    const showId = await seedShow(t, libraries, { title: 'Conflict Show' });
    const epNewerOmnarr = await seedUnit(t, showId, 1, 'Omnarr Newer', 1);
    const epTie = await seedUnit(t, showId, 2, 'Tie', 1);
    const epJellyfinNewer = await seedUnit(t, showId, 3, 'Jellyfin Newer', 1);
    const epNearEnd = await seedUnit(t, showId, 4, 'Near End', 1);
    const epUnknownDuration = await seedUnit(t, showId, 5, 'No Duration', 1);
    const epUntouched = await seedUnit(t, showId, 6, 'Untouched', 1);
    const epNoDate = await seedUnit(t, showId, 7, 'No Date', 1);

    await seedFile(t, { unitIds: [epNewerOmnarr], path: '/data/library/series/Conflict Show/S01E01.mkv', probe: PROBE_1000S });
    await seedFile(t, { unitIds: [epTie], path: '/data/library/series/Conflict Show/S01E02.mkv', probe: PROBE_1000S });
    await seedFile(t, { unitIds: [epJellyfinNewer], path: '/data/library/series/Conflict Show/S01E03.mkv', probe: PROBE_1000S });
    await seedFile(t, { unitIds: [epNearEnd], path: '/data/library/series/Conflict Show/S01E04.mkv', probe: PROBE_1000S });
    await seedFile(t, { unitIds: [epUnknownDuration], path: '/data/library/series/Conflict Show/S01E05.mkv', probe: PROBE_NO_DURATION });
    await seedFile(t, { unitIds: [epUntouched], path: '/data/library/series/Conflict Show/S01E06.mkv', probe: PROBE_1000S });
    await seedFile(t, { unitIds: [epNoDate], path: '/data/library/series/Conflict Show/S01E07.mkv', probe: PROBE_1000S });
    await settleUnitStates(t);

    const olderDate = Date.UTC(2025, 4, 1, 10, 0, 0);
    const tieDate = Date.UTC(2025, 5, 1, 10, 0, 0);
    const newerDate = Date.UTC(2025, 6, 1, 10, 0, 0);

    await t.run(async (ctx) => {
      await ctx.db.insert('watchStates', { viewerId: anna.id, unitId: epNewerOmnarr, positionSeconds: 200, watched: false, updatedAt: newerDate });
      await ctx.db.insert('watchStates', { viewerId: anna.id, unitId: epTie, positionSeconds: 150, watched: false, updatedAt: tieDate });
      await ctx.db.insert('watchStates', { viewerId: anna.id, unitId: epJellyfinNewer, positionSeconds: 100, watched: false, updatedAt: olderDate });
      await ctx.db.insert('watchStates', { viewerId: anna.id, unitId: epUntouched, positionSeconds: 400, watched: true, updatedAt: olderDate });
    });

    await completeInspect([{ id: 'jf-anna', username: 'Anna', isAdmin: false, resumeCount: 4, watchedCount: 4 }]);

    const conflictItems: WatchImportBatchItem[] = [
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Conflict Show — Omnarr Newer',
        season: 1,
        episode: 1,
        path: '/data/library/series/Conflict Show/S01E01.mkv',
        fileExists: true,
        positionSeconds: 500,
        watched: true,
        lastPlayedAt: olderDate,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Conflict Show — Tie',
        season: 1,
        episode: 2,
        path: '/data/library/series/Conflict Show/S01E02.mkv',
        fileExists: true,
        positionSeconds: 600,
        watched: true,
        lastPlayedAt: tieDate,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Conflict Show — Jellyfin Newer',
        season: 1,
        episode: 3,
        path: '/data/library/series/Conflict Show/S01E03.mkv',
        fileExists: true,
        positionSeconds: 350,
        watched: true,
        lastPlayedAt: newerDate,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Conflict Show — Near End',
        season: 1,
        episode: 4,
        path: '/data/library/series/Conflict Show/S01E04.mkv',
        fileExists: true,
        positionSeconds: 901,
        watched: false,
        lastPlayedAt: newerDate,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Conflict Show — No Duration',
        season: 1,
        episode: 5,
        path: '/data/library/series/Conflict Show/S01E05.mkv',
        fileExists: true,
        positionSeconds: 950,
        watched: false,
        lastPlayedAt: newerDate,
      },
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Conflict Show — No Date',
        season: 1,
        episode: 7,
        path: '/data/library/series/Conflict Show/S01E07.mkv',
        fileExists: true,
        positionSeconds: 0,
        watched: true,
        lastPlayedAt: null,
      },
    ];

    await runImport({ 'jf-anna': anna.id }, conflictItems);
    const firstStatus = await admin.as.query(api.api.watchImport.status, {});
    expect(firstStatus.run?.viewers).toEqual([{ viewerId: anna.id, resumeImported: 2, watchedImported: 3, keptOmnarr: 2 }]);

    const states = await t.run((ctx) =>
      ctx.db
        .query('watchStates')
        .withIndex('by_viewer_unit', (q) => q.eq('viewerId', anna.id))
        .collect(),
    );
    const byUnit = new Map(states.map((row) => [row.unitId, row]));

    expect(byUnit.get(epNewerOmnarr)).toMatchObject({ positionSeconds: 200, watched: false, updatedAt: newerDate });
    expect(byUnit.get(epTie)).toMatchObject({ positionSeconds: 150, watched: false, updatedAt: tieDate });
    expect(byUnit.get(epJellyfinNewer)).toMatchObject({ positionSeconds: 350, watched: true, updatedAt: newerDate });
    expect(byUnit.get(epNearEnd)).toMatchObject({ positionSeconds: 0, watched: true, updatedAt: newerDate });
    expect(byUnit.get(epUnknownDuration)).toMatchObject({ positionSeconds: 950, watched: false, updatedAt: newerDate });
    expect(byUnit.get(epUntouched)).toMatchObject({ positionSeconds: 400, watched: true, updatedAt: olderDate });
    expect(byUnit.get(epNoDate)).toMatchObject({ positionSeconds: 0, watched: true, updatedAt: 0 });

    await runImport({ 'jf-anna': anna.id }, conflictItems);
    const secondStatus = await admin.as.query(api.api.watchImport.status, {});
    expect(secondStatus.run?.viewers).toEqual([{ viewerId: anna.id, resumeImported: 0, watchedImported: 0, keptOmnarr: 6 }]);
  });

  test('a position imported from inside the credits is watched with no resume, except for an earlier episode in the same file', async () => {
    const showId = await seedShow(t, libraries, { title: 'Harbor Lights' });
    const first = await seedUnit(t, showId, 1);
    const last = await seedUnit(t, showId, 2);
    const path = '/data/library/series/Harbor Lights/Season 01/S01E01-E02.mkv';
    const { fileId } = await seedFile(t, { unitIds: [first, last], path, probe: PROBE_1000S });
    await t.run((ctx) => ctx.db.patch(fileId, { markers: { credits: { startSeconds: 800, endSeconds: 990, source: 'chapters' } } }));
    await settleUnitStates(t);
    await completeInspect([{ id: 'jf-anna', username: 'Anna', isAdmin: false, resumeCount: 1, watchedCount: 0 }]);

    await runImport({ 'jf-anna': anna.id }, [
      {
        viewerId: anna.id,
        jellyfinUserId: 'jf-anna',
        jellyfinUsername: 'Anna',
        kind: 'episode',
        title: 'Harbor Lights — Double',
        season: 1,
        episode: 1,
        path,
        fileExists: true,
        positionSeconds: 850,
        watched: false,
        lastPlayedAt: Date.UTC(2026, 0, 10),
      },
    ]);

    const watchOf = async (unitId: Id<'units'>) => (await anna.as.query(api.api.player.unit, { unitId }))!.watch;
    expect(await watchOf(last)).toEqual({ watched: true, resumeSeconds: null });
    expect(await watchOf(first)).toEqual({ watched: false, resumeSeconds: 850 });
  });

  test('dismiss refuses while running and forgets Jellyfin once finished', async () => {
    await completeInspect([{ id: 'jf-anna', username: 'Anna', isAdmin: false, resumeCount: 1, watchedCount: 0 }]);
    const started = await admin.as.mutation(api.api.watchImport.start, { mapping: { 'jf-anna': anna.id } });
    expect('jobId' in started).toBe(true);

    expect(await admin.as.mutation(api.api.watchImport.dismiss, {})).toEqual({ error: 'running' });

    const [leased] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'watchImport', max: 1 });
    await t.mutation(api.jobs.queue.complete, {
      ...worker,
      jobId: leased!.jobId,
      leaseEpoch: leased!.leaseEpoch,
      result: { class: 'watchImport', action: 'import', result: { outcome: 'done', total: 0 } },
    });

    expect(await admin.as.mutation(api.api.watchImport.dismiss, {})).toEqual({ ok: true });
    const status = await admin.as.query(api.api.watchImport.status, {});
    expect(status).toEqual({ available: false, dismissed: true, source: { status: 'noData' }, run: null });
  });

  test('settles step 1 conflicts across separate batches before writing or counting', async () => {
    const showId = await seedShow(t, libraries, { title: 'Batch Conflict Show' });
    const ep1 = await seedUnit(t, showId, 1, 'Pilot', 1);
    const ep1Path = '/data/library/series/Batch Conflict Show/Season 01/S01E01.mkv';
    await seedFile(t, { unitIds: [ep1], path: ep1Path, probe: PROBE_1000S });
    await t.run(async (ctx) => {
      await ctx.db.insert('externalIds', { workId: showId, provider: 'tmdb', value: '9911' });
    });
    await settleUnitStates(t);

    await completeInspect([
      { id: 'jf-a', username: 'A', isAdmin: false, resumeCount: 1, watchedCount: 0 },
      { id: 'jf-b', username: 'B', isAdmin: false, resumeCount: 1, watchedCount: 1 },
    ]);

    const started = await admin.as.mutation(api.api.watchImport.start, { mapping: { 'jf-a': anna.id, 'jf-b': anna.id } });
    if ('error' in started) throw new Error(`start refused: ${started.error}`);
    const [leased] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'watchImport', max: 1 });
    const sameDate = Date.UTC(2026, 1, 1, 12, 0, 0);

    await t.mutation(api.watchImport.apply.applyBatch, {
      ...worker,
      jobId: leased!.jobId,
      leaseEpoch: leased!.leaseEpoch,
      total: 2,
      processed: 1,
      items: [
        {
          viewerId: anna.id,
          jellyfinUserId: 'jf-a',
          jellyfinUsername: 'A',
          kind: 'episode',
          title: 'Batch Conflict Show — Pilot',
          season: 1,
          episode: 1,
          path: ep1Path,
          fileExists: true,
          positionSeconds: 100,
          watched: false,
          lastPlayedAt: sameDate,
        },
      ],
    });
    await t.mutation(api.watchImport.apply.applyBatch, {
      ...worker,
      jobId: leased!.jobId,
      leaseEpoch: leased!.leaseEpoch,
      total: 2,
      processed: 2,
      items: [
        {
          viewerId: anna.id,
          jellyfinUserId: 'jf-b',
          jellyfinUsername: 'B',
          kind: 'episode',
          title: 'Batch Conflict Show — Pilot',
          season: 1,
          episode: 1,
          path: '/data/library/series/Batch Conflict Show/Season 01/S01E01.old.mkv',
          fileExists: false,
          tmdbId: '9911',
          positionSeconds: 300,
          watched: true,
          lastPlayedAt: sameDate,
        },
      ],
    });
    await t.mutation(api.jobs.queue.complete, {
      ...worker,
      jobId: leased!.jobId,
      leaseEpoch: leased!.leaseEpoch,
      result: { class: 'watchImport', action: 'import', result: { outcome: 'done', total: 2 } },
    });

    const status = await admin.as.query(api.api.watchImport.status, {});
    expect(status.run?.viewers).toEqual([{ viewerId: anna.id, resumeImported: 1, watchedImported: 1, keptOmnarr: 0 }]);
    const saved = await t.run((ctx) =>
      ctx.db
        .query('watchStates')
        .withIndex('by_viewer_unit', (q) => q.eq('viewerId', anna.id).eq('unitId', ep1))
        .unique(),
    );
    expect(saved).toMatchObject({ positionSeconds: 300, watched: true, updatedAt: sameDate });
  });

  test('skips and does not count entries for a Viewer deleted between start and apply', async () => {
    const showId = await seedShow(t, libraries, { title: 'Deleted Viewer Show' });
    const ep1 = await seedUnit(t, showId, 1, 'Pilot', 1);
    const ep1Path = '/data/library/series/Deleted Viewer Show/Season 01/S01E01.mkv';
    await seedFile(t, { unitIds: [ep1], path: ep1Path, probe: PROBE_1000S });
    await settleUnitStates(t);

    await completeInspect([{ id: 'jf-ben', username: 'Ben', isAdmin: false, resumeCount: 1, watchedCount: 1 }]);
    const started = await admin.as.mutation(api.api.watchImport.start, { mapping: { 'jf-ben': ben.id } });
    if ('error' in started) throw new Error(`start refused: ${started.error}`);
    const [leased] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'watchImport', max: 1 });

    await admin.as.mutation(api.api.viewers.remove, { id: ben.id });

    await t.mutation(api.watchImport.apply.applyBatch, {
      ...worker,
      jobId: leased!.jobId,
      leaseEpoch: leased!.leaseEpoch,
      total: 1,
      processed: 1,
      items: [
        {
          viewerId: ben.id,
          jellyfinUserId: 'jf-ben',
          jellyfinUsername: 'Ben',
          kind: 'episode',
          title: 'Deleted Viewer Show — Pilot',
          season: 1,
          episode: 1,
          path: ep1Path,
          fileExists: true,
          positionSeconds: 200,
          watched: true,
          lastPlayedAt: Date.UTC(2026, 1, 2, 12, 0, 0),
        },
      ],
    });
    await t.mutation(api.jobs.queue.complete, {
      ...worker,
      jobId: leased!.jobId,
      leaseEpoch: leased!.leaseEpoch,
      result: { class: 'watchImport', action: 'import', result: { outcome: 'done', total: 1 } },
    });

    const benStates = await t.run((ctx) =>
      ctx.db
        .query('watchStates')
        .withIndex('by_viewer_unit', (q) => q.eq('viewerId', ben.id))
        .collect(),
    );
    expect(benStates).toEqual([]);
    const status = await admin.as.query(api.api.watchImport.status, {});
    expect(status.run?.viewers).toEqual([{ viewerId: ben.id, resumeImported: 0, watchedImported: 0, keptOmnarr: 0 }]);
  });
});
