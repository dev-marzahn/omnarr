import {
  Ack,
  compareJellyfinWatchCandidates,
  WATCH_IMPORT_COMMIT_BATCH,
  WATCH_IMPORT_UNMATCHED_CAP,
  WatchImportBatchRequest,
  type ExternalIdProvider,
  type WatchImportBatchItem,
  type WatchImportUnmatchedItem,
  type WatchImportUnmatchedReason,
  type WatchImportViewerResult,
} from '@omnarr/contracts';
import { v } from 'convex/values';

import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { fenced } from '../jobs/queue';
import { workerError, workerMutation } from '../lib/functions';
import { PAGE_OF_ROWS } from '../lib/limits';
import { applyImportedWatchBatch, type ImportedWatchOutcome } from '../player/watch';
import { watchImportRow } from './store';

type MatchOutcome = { unitIds: Id<'units'>[] } | { unmatched: WatchImportUnmatchedReason };

async function unitsByFilePath(ctx: QueryCtx, path: string): Promise<Id<'units'>[] | null> {
  const file = await ctx.db
    .query('files')
    .withIndex('by_path', (q) => q.eq('path', path))
    .first();
  if (!file) return null;
  const links = await ctx.db
    .query('fileUnits')
    .withIndex('by_file', (q) => q.eq('fileId', file._id))
    .collect();
  return links.length > 0 ? links.map((link) => link.unitId) : null;
}

async function workByExternalIds(ctx: QueryCtx, item: WatchImportBatchItem): Promise<Id<'works'> | null> {
  const workKind = item.kind === 'movie' ? 'movie' : 'series';
  const lookups: [ExternalIdProvider, string | undefined][] = [
    ['tmdb', item.tmdbId],
    ['tvdb', item.tvdbId],
    ['imdb', item.imdbId],
  ];
  for (const [provider, value] of lookups) {
    if (!value) continue;
    const refs = await ctx.db
      .query('externalIds')
      .withIndex('by_provider_value', (q) => q.eq('provider', provider).eq('value', value))
      .collect();
    for (const ref of refs) {
      if (!ref.workId) continue;
      const work = await ctx.db.get(ref.workId);
      if (work && work.kind === workKind) return work._id;
    }
  }
  return null;
}

function isUnderLibraryRoots(path: string | undefined, libraryRoots: readonly string[]): boolean {
  if (!path) return false;
  return libraryRoots.some((root) => path.startsWith(`${root}/`));
}

async function matchItemToUnits(ctx: QueryCtx, item: WatchImportBatchItem, libraryRoots: readonly string[]): Promise<MatchOutcome> {
  if (item.path) {
    const byPath = await unitsByFilePath(ctx, item.path);
    if (byPath) return { unitIds: byPath };
  }
  const hasIds = Boolean(item.tmdbId || item.tvdbId || item.imdbId);
  if (hasIds) {
    const workId = await workByExternalIds(ctx, item);
    if (workId) {
      if (item.kind === 'movie') {
        const units = await ctx.db
          .query('units')
          .withIndex('by_work', (q) => q.eq('workId', workId))
          .collect();
        const movie = units.find((unit) => unit.kind === 'movie');
        return movie ? { unitIds: [movie._id] } : { unmatched: 'noFile' };
      }
      if (item.season !== undefined && item.episode !== undefined) {
        const unit = await ctx.db
          .query('units')
          .withIndex('by_work_tmdb', (q) => q.eq('workId', workId).eq('tmdbSeason', item.season).eq('tmdbEpisode', item.episode))
          .first();
        return unit ? { unitIds: [unit._id] } : { unmatched: 'episodeNotInOmnarr' };
      }
      return { unmatched: 'episodeNotInOmnarr' };
    }
    if (item.fileExists) return { unmatched: 'notInLibrary' };
    return { unmatched: isUnderLibraryRoots(item.path, libraryRoots) ? 'titleDeleted' : 'notInLibrary' };
  }
  return { unmatched: item.fileExists ? 'notInLibrary' : 'unidentified' };
}

type UnmatchedSource = Pick<WatchImportBatchItem, 'jellyfinUserId' | 'jellyfinUsername' | 'viewerId' | 'title' | 'kind' | 'season' | 'episode'>;

function toUnmatched(item: UnmatchedSource, reason: WatchImportUnmatchedReason): WatchImportUnmatchedItem {
  return {
    jellyfinUserId: item.jellyfinUserId,
    jellyfinUsername: item.jellyfinUsername,
    viewerId: item.viewerId,
    title: item.title,
    kind: item.kind,
    ...(item.season !== undefined ? { season: item.season } : {}),
    ...(item.episode !== undefined ? { episode: item.episode } : {}),
    reason,
  };
}

function appendUnmatched(
  existing: WatchImportUnmatchedItem[],
  existingTotal: number,
  additions: WatchImportUnmatchedItem[],
): { unmatched: WatchImportUnmatchedItem[]; unmatchedTotal: number } {
  const unmatched = [...existing];
  let unmatchedTotal = existingTotal;
  for (const item of additions) {
    unmatchedTotal += 1;
    if (unmatched.length < WATCH_IMPORT_UNMATCHED_CAP) unmatched.push(item);
  }
  return { unmatched, unmatchedTotal };
}

async function upsertStagedWinner(ctx: MutationCtx, jobId: Id<'jobs'>, unitId: Id<'units'>, item: WatchImportBatchItem): Promise<void> {
  const existing = await ctx.db
    .query('watchImportStaged')
    .withIndex('by_job_viewer_unit', (q) => q.eq('jobId', jobId).eq('viewerId', item.viewerId).eq('unitId', unitId))
    .unique();
  const fields = {
    jellyfinUserId: item.jellyfinUserId,
    jellyfinUsername: item.jellyfinUsername,
    kind: item.kind,
    title: item.title,
    ...(item.season !== undefined ? { season: item.season } : {}),
    ...(item.episode !== undefined ? { episode: item.episode } : {}),
    positionSeconds: item.positionSeconds,
    watched: item.watched,
    lastPlayedAt: item.lastPlayedAt,
  };
  if (!existing) {
    await ctx.db.insert('watchImportStaged', { jobId, viewerId: item.viewerId, unitId, ...fields });
    return;
  }
  if (compareJellyfinWatchCandidates(item, existing) > 0) {
    await ctx.db.patch(existing._id, fields);
  }
}

async function stageBatchItems(ctx: MutationCtx, jobId: Id<'jobs'>, items: WatchImportBatchItem[]): Promise<WatchImportUnmatchedItem[]> {
  const libraries = await ctx.db.query('libraries').collect();
  const libraryRoots = libraries.map((library) => library.rootPath);
  const newUnmatched: WatchImportUnmatchedItem[] = [];

  for (const item of items) {
    const match = await matchItemToUnits(ctx, item, libraryRoots);
    if ('unmatched' in match) {
      newUnmatched.push(toUnmatched(item, match.unmatched));
      continue;
    }
    for (const unitId of match.unitIds) {
      await upsertStagedWinner(ctx, jobId, unitId, item);
    }
  }
  return newUnmatched;
}

type StagedOutcome = { entry: { staged: Doc<'watchImportStaged'> }; result: ImportedWatchOutcome };

function tallyCommitOutcomes(
  existingViewers: WatchImportViewerResult[],
  outcomes: StagedOutcome[],
): { viewers: WatchImportViewerResult[]; noFileUnmatched: WatchImportUnmatchedItem[] } {
  const byViewer = new Map<string, WatchImportViewerResult>(existingViewers.map((entry) => [entry.viewerId, { ...entry }]));
  const noFileUnmatched: WatchImportUnmatchedItem[] = [];

  for (const {
    entry: { staged: item },
    result,
  } of outcomes) {
    if (result.outcome === 'viewerDeleted') continue;
    if (result.outcome === 'noFile') {
      noFileUnmatched.push(toUnmatched(item, 'noFile'));
      continue;
    }
    const tally = byViewer.get(item.viewerId) ?? { viewerId: item.viewerId, resumeImported: 0, watchedImported: 0, keptOmnarr: 0 };
    byViewer.set(item.viewerId, tally);
    if (result.outcome === 'keptOmnarr') {
      tally.keptOmnarr += 1;
    } else {
      if (result.watched) tally.watchedImported += 1;
      if (result.hasResume) tally.resumeImported += 1;
    }
  }
  return { viewers: [...byViewer.values()], noFileUnmatched };
}

export async function commitStagedPage(ctx: MutationCtx, jobId: Id<'jobs'>, total: number): Promise<void> {
  const row = await watchImportRow(ctx);
  if (!row || row.run?.jobId !== jobId || row.run.state !== 'running') {
    await clearStagedPage(ctx, jobId);
    return;
  }
  const page = await ctx.db
    .query('watchImportStaged')
    .withIndex('by_job', (q) => q.eq('jobId', jobId))
    .take(WATCH_IMPORT_COMMIT_BATCH);

  const outcomes = await applyImportedWatchBatch(
    ctx,
    page.map((staged) => ({
      staged,
      viewerId: staged.viewerId,
      unitId: staged.unitId,
      positionSeconds: staged.positionSeconds,
      watched: staged.watched,
      updatedAt: staged.lastPlayedAt ?? 0,
    })),
  );
  for (const entry of page) await ctx.db.delete(entry._id);

  const { viewers, noFileUnmatched } = tallyCommitOutcomes(row.run.viewers, outcomes);
  const { unmatched, unmatchedTotal } = appendUnmatched(row.run.unmatched, row.run.unmatchedTotal, noFileUnmatched);

  if (page.length === WATCH_IMPORT_COMMIT_BATCH) {
    await ctx.db.patch(row._id, { run: { ...row.run, viewers, unmatched, unmatchedTotal } });
    await ctx.scheduler.runAfter(0, internal.watchImport.apply.commitStaged, { jobId, total });
    return;
  }

  await ctx.db.patch(row._id, {
    run: {
      ...row.run,
      state: 'done',
      finishedAt: Date.now(),
      processed: total,
      total,
      viewers,
      unmatched,
      unmatchedTotal,
    },
  });
}

export const commitStaged = internalMutation({
  args: { jobId: v.id('jobs'), total: v.number() },
  returns: v.null(),
  handler: async (ctx, { jobId, total }) => {
    await commitStagedPage(ctx, jobId, total);
    return null;
  },
});

export async function clearStagedPage(ctx: MutationCtx, jobId: Id<'jobs'>): Promise<void> {
  const page = await ctx.db
    .query('watchImportStaged')
    .withIndex('by_job', (q) => q.eq('jobId', jobId))
    .take(PAGE_OF_ROWS);
  for (const entry of page) await ctx.db.delete(entry._id);
  if (page.length === PAGE_OF_ROWS) {
    await ctx.scheduler.runAfter(0, internal.watchImport.apply.clearStaged, { jobId });
  }
}

export const clearStaged = internalMutation({
  args: { jobId: v.id('jobs') },
  returns: v.null(),
  handler: async (ctx, { jobId }) => {
    await clearStagedPage(ctx, jobId);
    return null;
  },
});

export const applyBatch = workerMutation({
  args: WatchImportBatchRequest.shape,
  returns: Ack,
  handler: async (ctx, { jobId, leaseEpoch, total, processed, items }) => {
    const job = await fenced(ctx, jobId, leaseEpoch);
    if (job.payload?.class !== 'watchImport' || job.payload.action !== 'import') {
      throw workerError('invalidResult', { expected: 'watchImport/import' });
    }
    const row = await watchImportRow(ctx);
    if (!row || row.run?.jobId !== jobId || row.run.state !== 'running') return null;

    const newUnmatched = await stageBatchItems(ctx, jobId, items);
    const { unmatched, unmatchedTotal } = appendUnmatched(row.run.unmatched, row.run.unmatchedTotal, newUnmatched);
    const stagedProcessed = total > 0 ? Math.min(processed, total - 1) : 0;
    await ctx.db.patch(row._id, {
      run: {
        ...row.run,
        total,
        processed: stagedProcessed,
        unmatched,
        unmatchedTotal,
      },
    });
    return null;
  },
});
