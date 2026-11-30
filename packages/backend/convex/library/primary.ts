import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';

export async function primaryFileOf(ctx: QueryCtx, unitId: Id<'units'>): Promise<Doc<'files'> | null> {
  const versions = await ctx.db
    .query('fileVersions')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .order('desc')
    .collect();
  for (const version of versions) {
    if (version.kind !== 'primary') continue;
    const file = await ctx.db.get(version.fileId);
    if (file && file.missingSince === undefined) return file;
  }
  return null;
}

export const durationSecondsOf = (file: Doc<'files'>): number | null => (file.probe?.durationMs === undefined ? null : file.probe.durationMs / 1000);
