import type { WatchImportSource } from '@omnarr/contracts';

import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

export const UNKNOWN_SOURCE: WatchImportSource = { status: 'unknown' };

export type WatchImportState = Pick<Doc<'watchImports'>, '_id' | 'dismissedAt' | 'source' | 'mapping' | 'run'>;

export function watchImportRow(ctx: QueryCtx): Promise<Doc<'watchImports'> | null> {
  return ctx.db.query('watchImports').first();
}

export async function ensureWatchImportRow(ctx: MutationCtx): Promise<WatchImportState> {
  const existing = await watchImportRow(ctx);
  if (existing) return existing;
  const _id = await ctx.db.insert('watchImports', { source: UNKNOWN_SOURCE, mapping: {} });
  return { _id, source: UNKNOWN_SOURCE, mapping: {} };
}

export function isWatchImportAvailable(row: Pick<Doc<'watchImports'>, 'dismissedAt' | 'source'> | null): boolean {
  if (!row || row.dismissedAt !== undefined) return false;
  return row.source.status === 'ready' || row.source.status === 'unreadable';
}
