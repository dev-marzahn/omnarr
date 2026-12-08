import { CODE_LOOKUP_WINDOW_MS } from '@omnarr/contracts';
import { v } from 'convex/values';

import { internalMutation } from '../_generated/server';
import { purgeExpiredExchangeTokens } from './sessions';

const PURGE_BATCH = 100;

export const purgeExpired = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const expired = await ctx.db
      .query('deviceCodes')
      .withIndex('by_expires_at', (q) => q.lte('expiresAt', now))
      .take(PURGE_BATCH);
    for (const row of expired) await ctx.db.delete(row._id);

    const used = await ctx.db
      .query('deviceCodes')
      .withIndex('by_status', (q) => q.eq('status', 'used'))
      .take(PURGE_BATCH);
    for (const row of used) await ctx.db.delete(row._id);

    const staleAttempts = await ctx.db
      .query('deviceCodeAttempts')
      .withIndex('by_window_start', (q) => q.lte('windowStart', now - CODE_LOOKUP_WINDOW_MS))
      .take(PURGE_BATCH);
    for (const attempt of staleAttempts) await ctx.db.delete(attempt._id);

    await purgeExpiredExchangeTokens(ctx, now, PURGE_BATCH);
    return null;
  },
});
