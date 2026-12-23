import {
  type Marker,
  markedAs,
  reachesCredits,
  shouldReplaceOmnarrWatch,
  stoppedAt,
  unitWatch,
  UNKNOWN_TIMELINE,
  type WatchResult,
  type WatchTimeline,
} from '@omnarr/contracts';
import type { WithoutSystemFields } from 'convex/server';
import { v } from 'convex/values';

import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { findUser } from '../lib/authAccounts';
import { PAGE_OF_ROWS } from '../lib/limits';
import { markersOf } from '../library/markers';
import { durationSecondsOf, primaryFileOf } from '../library/primary';

export async function timelineOf(ctx: QueryCtx, unitId: Id<'units'>, file: Doc<'files'> | null): Promise<WatchTimeline> {
  if (!file) return UNKNOWN_TIMELINE;
  return { durationSeconds: durationSecondsOf(file), markers: await markersOf(ctx, unitId, file) };
}

export function watchStateOf(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>): Promise<Doc<'watchStates'> | null> {
  return ctx.db
    .query('watchStates')
    .withIndex('by_viewer_unit', (q) => q.eq('viewerId', viewerId).eq('unitId', unitId))
    .unique();
}

export type WatchKey = Pick<Doc<'watchStates'>, 'viewerId' | 'unitId'>;

type WatchFields = Omit<WithoutSystemFields<Doc<'watchStates'>>, keyof WatchKey>;

export async function writeWatchState(ctx: MutationCtx, key: WatchKey, row: Doc<'watchStates'> | null, fields: WatchFields): Promise<void> {
  if (row) await ctx.db.patch(row._id, fields);
  else await ctx.db.insert('watchStates', { ...key, ...fields });
}

export async function savePosition(ctx: MutationCtx, key: WatchKey, seconds: number): Promise<WatchResult> {
  const file = await primaryFileOf(ctx, key.unitId);
  if (!file) return { error: 'notPlayable' };
  const timeline = await timelineOf(ctx, key.unitId, file);
  const row = await watchStateOf(ctx, key.viewerId, key.unitId);
  const stored = stoppedAt(seconds, row?.watched ?? false, timeline);
  await writeWatchState(ctx, key, row, { ...stored, updatedAt: Date.now() });
  return unitWatch(stored, timeline);
}

export async function creditsFound(ctx: MutationCtx, unitId: Id<'units'>, credits: Marker): Promise<void> {
  const rows = await ctx.db
    .query('watchStates')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .collect();
  const stoppedInside = rows.filter((row) => reachesCredits(row.positionSeconds, credits));
  await Promise.all(stoppedInside.map((row) => ctx.db.patch(row._id, markedAs(true))));
}

export async function setWatched(ctx: MutationCtx, key: WatchKey, watched: boolean): Promise<WatchResult> {
  if (!(await primaryFileOf(ctx, key.unitId))) return { error: 'notPlayable' };
  await writeWatchState(ctx, key, await watchStateOf(ctx, key.viewerId, key.unitId), { ...markedAs(watched), updatedAt: Date.now() });
  return { watched, resumeSeconds: null };
}

export type ImportedWatchEntry = {
  viewerId: string;
  unitId: Id<'units'>;
  positionSeconds: number;
  watched: boolean;
  updatedAt: number;
};

export type ImportedWatchOutcome =
  | { outcome: 'viewerDeleted' }
  | { outcome: 'noFile' }
  | { outcome: 'keptOmnarr' }
  | { outcome: 'imported'; watched: boolean; hasResume: boolean };

export async function applyImportedWatchBatch<T extends ImportedWatchEntry>(
  ctx: MutationCtx,
  entries: T[],
): Promise<{ entry: T; result: ImportedWatchOutcome }[]> {
  const viewerExists = new Map<string, boolean>();
  const outcomes: { entry: T; result: ImportedWatchOutcome }[] = [];
  for (const entry of entries) {
    let alive = viewerExists.get(entry.viewerId);
    if (alive === undefined) {
      alive = (await findUser(ctx, '_id', entry.viewerId)) !== null;
      viewerExists.set(entry.viewerId, alive);
    }
    if (!alive) {
      outcomes.push({ entry, result: { outcome: 'viewerDeleted' } });
      continue;
    }
    const file = await primaryFileOf(ctx, entry.unitId);
    if (!file) {
      outcomes.push({ entry, result: { outcome: 'noFile' } });
      continue;
    }
    const existing = await watchStateOf(ctx, entry.viewerId, entry.unitId);
    if (!shouldReplaceOmnarrWatch(entry.updatedAt, existing ? existing.updatedAt : null)) {
      outcomes.push({ entry, result: { outcome: 'keptOmnarr' } });
      continue;
    }
    const stored = stoppedAt(entry.positionSeconds, entry.watched, await timelineOf(ctx, entry.unitId, file));
    const key = { viewerId: entry.viewerId, unitId: entry.unitId };
    await writeWatchState(ctx, key, existing, { ...stored, updatedAt: entry.updatedAt });
    outcomes.push({ entry, result: { outcome: 'imported', watched: stored.watched, hasResume: stored.positionSeconds > 0 } });
  }
  return outcomes;
}

export const forgetViewer = internalMutation({
  args: { viewerId: v.string() },
  returns: v.null(),
  handler: async (ctx, { viewerId }) => {
    const page = await ctx.db
      .query('watchStates')
      .withIndex('by_viewer_unit', (q) => q.eq('viewerId', viewerId))
      .take(PAGE_OF_ROWS);
    for (const row of page) await ctx.db.delete(row._id);
    if (page.length === PAGE_OF_ROWS) await ctx.scheduler.runAfter(0, internal.player.watch.forgetViewer, { viewerId });
    return null;
  },
});
