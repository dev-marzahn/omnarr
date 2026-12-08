import { sendEvent } from '@dev-marzahn/convex-workflow-migrations';
import { jobEventName } from '@omnarr/contracts';

import { components } from '../_generated/api';
import { workflow } from '../pipeline/workflow';
import { defineMigration } from './_generated';

export default defineMigration({
  table: 'jobs',
  batchSize: 50,
  migrateOne: async (ctx, job) => {
    if (job.class !== 'publish') return undefined;
    for (const row of await ctx.db
      .query('jobProgress')
      .withIndex('by_job', (q) => q.eq('jobId', job._id))
      .collect()) {
      await ctx.db.delete(row._id);
    }
    const live = job.status === 'queued' || job.status === 'waiting' || job.status === 'leased';
    if (live && job.workflowId) {
      const status = await workflow.status(ctx, job.workflowId);
      if (status.type === 'inProgress') {
        await sendEvent(ctx, components.workflow, {
          workflowId: job.workflowId,
          name: jobEventName(job._id),
          value: { outcome: 'cancelled', jobId: job._id },
        });
      }
    }
    await ctx.db.delete(job._id);
    return undefined;
  },
});
