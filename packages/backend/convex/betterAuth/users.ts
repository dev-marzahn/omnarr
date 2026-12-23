import { v } from 'convex/values';

import { query } from './_generated/server';

export const deletedAmong = query({
  args: { ids: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, { ids }) => {
    const deleted: string[] = [];
    for (const id of ids) {
      const userId = ctx.db.normalizeId('user', id);
      if (userId && !(await ctx.db.get(userId))) deleted.push(id);
    }
    return deleted;
  },
});
