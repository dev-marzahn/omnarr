import { noPreferences, type ViewerPreferences } from '@omnarr/contracts';

import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

function preferencesRowOf(ctx: QueryCtx, viewerId: string): Promise<Doc<'viewerPreferences'> | null> {
  return ctx.db
    .query('viewerPreferences')
    .withIndex('by_viewer', (q) => q.eq('viewerId', viewerId))
    .unique();
}

export async function preferencesOf(ctx: QueryCtx, viewerId: string): Promise<ViewerPreferences> {
  const row = await preferencesRowOf(ctx, viewerId);
  if (!row) return noPreferences();
  const { audioLanguages, subtitleLanguages, showSubtitles } = row;
  return { audioLanguages, subtitleLanguages, showSubtitles };
}

export async function savePreferences(ctx: MutationCtx, viewerId: string, preferences: ViewerPreferences): Promise<void> {
  const row = await preferencesRowOf(ctx, viewerId);
  if (row) await ctx.db.patch(row._id, preferences);
  else await ctx.db.insert('viewerPreferences', { viewerId, ...preferences });
}

export async function forgetPreferences(ctx: MutationCtx, viewerId: string): Promise<void> {
  const row = await preferencesRowOf(ctx, viewerId);
  if (row) await ctx.db.delete(row._id);
}
