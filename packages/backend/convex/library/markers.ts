import type { Markers } from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';

async function isLastUnitIn(ctx: QueryCtx, fileId: Id<'files'>, unitId: Id<'units'>): Promise<boolean> {
  const links = await ctx.db
    .query('fileUnits')
    .withIndex('by_file', (q) => q.eq('fileId', fileId))
    .collect();
  return links.some((link) => link.unitId === unitId && link.part === link.partCount);
}

export async function markersOf(ctx: QueryCtx, unitId: Id<'units'>, file: Doc<'files'>): Promise<Markers> {
  const { credits, ...intro } = file.markers ?? {};
  return credits && (await isLastUnitIn(ctx, file._id, unitId)) ? { ...intro, credits } : intro;
}
