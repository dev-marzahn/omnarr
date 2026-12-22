import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';

export async function linkUnits(ctx: Pick<MutationCtx, 'db'>, fileId: Id<'files'>, unitIds: Id<'units'>[]): Promise<void> {
  const partCount = unitIds.length;
  for (const [index, unitId] of unitIds.entries()) {
    await ctx.db.insert('fileUnits', { fileId, unitId, ...(partCount > 1 ? { part: index + 1, partCount } : {}) });
  }
}
