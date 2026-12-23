import { markedAs, OFFLINE_WATCH_ENTRIES_CAP, type OfflineWatchEntry, type OfflineWatchOutcome, shouldReplaceOmnarrWatch, stoppedAt } from '@omnarr/contracts';

import type { MutationCtx } from '../_generated/server';
import { primaryFileOf } from '../library/primary';
import { timelineOf, type WatchKey, watchStateOf, writeWatchState } from './watch';

async function mergeEntry(ctx: MutationCtx, key: WatchKey, entry: OfflineWatchEntry, now: number): Promise<OfflineWatchOutcome> {
  if (!(await ctx.db.get(key.unitId))) return 'notInLibrary';
  const row = await watchStateOf(ctx, key.viewerId, key.unitId);
  const aheadTimesMerged = row?.aheadTimesMerged ?? [];
  const isResent = aheadTimesMerged.includes(entry.at);
  if (isResent || !shouldReplaceOmnarrWatch(entry.at, row?.updatedAt ?? null)) return 'keptServer';

  const stored =
    'watched' in entry
      ? markedAs(entry.watched)
      : stoppedAt(entry.seconds, row?.watched ?? false, await timelineOf(ctx, key.unitId, await primaryFileOf(ctx, key.unitId)));
  const updatedAt = Math.min(entry.at, now);
  await writeWatchState(ctx, key, row, {
    ...stored,
    updatedAt,
    aheadTimesMerged: [...aheadTimesMerged, entry.at].filter((at) => at > updatedAt).slice(-OFFLINE_WATCH_ENTRIES_CAP),
  });
  return 'saved';
}

export async function saveOfflineWatch(ctx: MutationCtx, viewerId: string, entries: OfflineWatchEntry[]): Promise<OfflineWatchOutcome[]> {
  const now = Date.now();
  const outcomes: OfflineWatchOutcome[] = [];
  const oldestFirst = [...entries.entries()].sort(([, a], [, b]) => a.at - b.at);
  for (const [index, entry] of oldestFirst) outcomes[index] = await mergeEntry(ctx, { viewerId, unitId: entry.unitId }, entry, now);
  return outcomes;
}
