import { isLegacyJellyfinPayload } from '@omnarr/contracts';

import { defineMigration } from './_generated';

export default defineMigration({
  table: 'jobs',
  batchSize: 50,
  migrateOne: async (ctx, job) => {
    if (!isLegacyJellyfinPayload(job.payload)) return undefined;
    const live = job.status === 'queued' || job.status === 'waiting' || job.status === 'leased';
    for (const row of await ctx.db
      .query('jobProgress')
      .withIndex('by_job', (q) => q.eq('jobId', job._id))
      .collect()) {
      await ctx.db.delete(row._id);
    }
    return {
      status: live ? ('cancelled' as const) : job.status,
      payload: undefined,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      availableAt: undefined,
    };
  },
});
