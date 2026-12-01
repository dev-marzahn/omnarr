import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { cancelJob } from '../jobs/queue';
import { transition } from './stateMachine';

export const pendingRenditionsOf = (ctx: QueryCtx, fileId: Id<'files'>) =>
  ctx.db
    .query('renditions')
    .withIndex('by_source_file', (q) => q.eq('sourceFileId', fileId))
    .filter((q) => q.eq(q.field('state'), 'pending'));

export const pendingPreparationsOf = (ctx: QueryCtx, fileId: Id<'files'>) =>
  pendingRenditionsOf(ctx, fileId).filter((q) => q.eq(q.field('rungHeight'), undefined));

export const pendingRungsOf = (ctx: QueryCtx, fileId: Id<'files'>) => pendingRenditionsOf(ctx, fileId).filter((q) => q.neq(q.field('rungHeight'), undefined));

export type RenditionWithJob = { rendition: Doc<'renditions'>; job: Doc<'jobs'> | null };

export const withJobs = (ctx: QueryCtx, renditions: Doc<'renditions'>[]): Promise<RenditionWithJob[]> =>
  Promise.all(renditions.map(async (rendition) => ({ rendition, job: await ctx.db.get(rendition.jobId) })));

export type LiveRendition = { rendition: Doc<'renditions'>; job: Doc<'jobs'> };

export const live = (entry: RenditionWithJob): entry is LiveRendition => entry.job !== null && !entry.job.cancelRequested;

export async function cancelRendition(ctx: MutationCtx, rendition: Doc<'renditions'>): Promise<void> {
  const endsThroughItsJob = await cancelJob(ctx, rendition.jobId);
  if (!endsThroughItsJob && (await ctx.db.get(rendition._id))?.state === 'pending')
    await transition(ctx, 'rendition', rendition._id, 'cancelled', { kind: 'cancelled', message: 'Preparation cancelled.' });
}
