import {
  type Marker,
  type Markers,
  RESUME_FROM_FRACTION,
  shouldReplaceOmnarrWatch,
  type UnitWatch,
  WATCHED_FROM_FRACTION,
  type WatchResult,
} from '@omnarr/contracts';
import { v } from 'convex/values';

import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { findUser } from '../lib/authAccounts';
import { PAGE_OF_ROWS } from '../lib/limits';
import { markersOf } from '../library/markers';
import { durationSecondsOf, primaryFileOf } from '../library/primary';

type Stored = Pick<Doc<'watchStates'>, 'positionSeconds' | 'watched'>;

const UNSEEN: Stored = { positionSeconds: 0, watched: false };
const WATCHED: Stored = { positionSeconds: 0, watched: true };

export type Timeline = { durationSeconds: number | null; markers: Markers };

export const UNKNOWN_TIMELINE: Timeline = { durationSeconds: null, markers: {} };

export const timelineOf = async (ctx: QueryCtx, unitId: Id<'units'>, file: Doc<'files'>): Promise<Timeline> => ({
  durationSeconds: durationSecondsOf(file),
  markers: await markersOf(ctx, unitId, file),
});

const reachesCredits = (seconds: number, credits: Marker): boolean => seconds >= credits.startSeconds;

function reachesWatched(seconds: number, { durationSeconds, markers: { credits } }: Timeline): boolean {
  if (credits) return reachesCredits(seconds, credits);
  return durationSeconds !== null && seconds > durationSeconds * WATCHED_FROM_FRACTION;
}

function offersResume(seconds: number, timeline: Timeline): boolean {
  const resumeFrom = (timeline.durationSeconds ?? 0) * RESUME_FROM_FRACTION;
  return seconds > 0 && seconds >= resumeFrom && !reachesWatched(seconds, timeline);
}

export const unitWatch = (stored: Stored | null, timeline: Timeline): UnitWatch => {
  const { positionSeconds, watched } = stored ?? UNSEEN;
  return { watched, resumeSeconds: offersResume(positionSeconds, timeline) ? positionSeconds : null };
};

const storedAt = (positionSeconds: number, watchedBefore: boolean, timeline: Timeline): Stored =>
  reachesWatched(positionSeconds, timeline) ? WATCHED : { positionSeconds, watched: watchedBefore };

export function watchStateOf(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>): Promise<Doc<'watchStates'> | null> {
  return ctx.db
    .query('watchStates')
    .withIndex('by_viewer_unit', (q) => q.eq('viewerId', viewerId).eq('unitId', unitId))
    .unique();
}

type WatchKey = { viewerId: string; unitId: Id<'units'> };

async function writeWatchState(ctx: MutationCtx, key: WatchKey, row: Doc<'watchStates'> | null, stored: Stored): Promise<void> {
  const fields = { ...stored, updatedAt: Date.now() };
  if (row) await ctx.db.patch(row._id, fields);
  else await ctx.db.insert('watchStates', { ...key, ...fields });
}

export async function savePosition(ctx: MutationCtx, key: WatchKey, seconds: number): Promise<WatchResult> {
  const file = await primaryFileOf(ctx, key.unitId);
  if (!file) return { error: 'notPlayable' };
  const timeline = await timelineOf(ctx, key.unitId, file);
  const row = await watchStateOf(ctx, key.viewerId, key.unitId);
  const stored = storedAt(seconds, row?.watched ?? false, timeline);
  await writeWatchState(ctx, key, row, stored);
  return unitWatch(stored, timeline);
}

export async function creditsFound(ctx: MutationCtx, unitId: Id<'units'>, credits: Marker): Promise<void> {
  const rows = await ctx.db
    .query('watchStates')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .collect();
  const stoppedInside = rows.filter((row) => reachesCredits(row.positionSeconds, credits));
  await Promise.all(stoppedInside.map((row) => ctx.db.patch(row._id, WATCHED)));
}

export async function setWatched(ctx: MutationCtx, key: WatchKey, watched: boolean): Promise<WatchResult> {
  if (!(await primaryFileOf(ctx, key.unitId))) return { error: 'notPlayable' };
  await writeWatchState(ctx, key, await watchStateOf(ctx, key.viewerId, key.unitId), { positionSeconds: 0, watched });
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
    const stored = storedAt(entry.positionSeconds, entry.watched, await timelineOf(ctx, entry.unitId, file));
    const fields = { ...stored, updatedAt: entry.updatedAt };
    if (existing) await ctx.db.patch(existing._id, fields);
    else await ctx.db.insert('watchStates', { viewerId: entry.viewerId, unitId: entry.unitId, ...fields });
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
