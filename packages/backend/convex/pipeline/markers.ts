import type { Markers, MarkersJobFile, MarkersPayload, MarkersResult } from '@omnarr/contracts';
import { type ObjectType, v } from 'convex/values';

import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { cancelJob, enqueueJob } from '../jobs/queue';
import { markersOf } from '../library/markers';
import { activeUnitsOfFile } from '../library/naming';
import { primaryFileOf } from '../library/primary';
import { creditsFound } from '../player/watch';
import { deleteJobRow } from './retention';

const seasonArgs = { workId: v.id('works'), season: v.optional(v.number()) };
type Season = ObjectType<typeof seasonArgs>;

const jobsOfSeason = (ctx: QueryCtx, { workId, season }: Season) =>
  ctx.db
    .query('jobs')
    .withIndex('by_work_season', (q) => q.eq('workId', workId).eq('season', season))
    .collect();

const awaitsAWorker = (job: Doc<'jobs'>): boolean => job.status === 'queued' || job.status === 'waiting';

async function seasonsHolding(ctx: QueryCtx, fileIds: Id<'files'>[]): Promise<Season[]> {
  const seasons = new Map<string, Season>();
  for (const fileId of fileIds)
    for (const { workId, tmdbSeason } of await activeUnitsOfFile(ctx, fileId)) seasons.set(`${workId}:${tmdbSeason}`, { workId, season: tmdbSeason });
  return [...seasons.values()];
}

async function primariesOf(ctx: QueryCtx, { workId, season }: Season): Promise<Doc<'files'>[]> {
  const units = await ctx.db
    .query('units')
    .withIndex('by_work_tmdb', (q) => q.eq('workId', workId).eq('tmdbSeason', season))
    .collect();
  const files = new Map<Id<'files'>, Doc<'files'>>();
  for (const unit of units) {
    const file = await primaryFileOf(ctx, unit._id);
    if (file) files.set(file._id, file);
  }
  return [...files.values()];
}

const bothFromChapters = ({ intro, credits }: Markers): boolean => intro?.source === 'chapters' && credits?.source === 'chapters';

const jobFileOf = ({ _id, path, inode, markers }: Doc<'files'>): MarkersJobFile => ({
  fileId: _id,
  path,
  inode,
  needsMarkers: !markers || !bothFromChapters(markers),
});

export async function checkSeasonsOf(ctx: MutationCtx, fileIds: Id<'files'>[]): Promise<void> {
  for (const season of await seasonsHolding(ctx, fileIds)) await ctx.scheduler.runAfter(0, internal.pipeline.markers.queueSeason, season);
}

export const queueSeason = internalMutation({
  args: seasonArgs,
  returns: v.null(),
  handler: async (ctx, season) => {
    const work = await ctx.db.get(season.workId);
    const files = await primariesOf(ctx, season);
    if (!work || files.length === 0) return null;
    const payload: MarkersPayload = { class: 'markers', workKind: work.kind, files: files.map(jobFileOf) };
    const jobs = await jobsOfSeason(ctx, season);
    const waiting = jobs.find(awaitsAWorker);
    if (waiting) {
      await ctx.db.patch(waiting._id, { payload, seasonAskedAgain: undefined });
      return null;
    }
    const running = jobs.find((job) => job.status === 'leased');
    if (running) {
      await ctx.db.patch(running._id, { seasonAskedAgain: true });
      return null;
    }
    for (const job of jobs) await deleteJobRow(ctx, job);
    await enqueueJob(ctx, { payload, idempotencyKey: `markers:${crypto.randomUUID()}`, ...season });
    return null;
  },
});

export async function followMovedFile(ctx: MutationCtx, fileId: Id<'files'>, path: string): Promise<void> {
  for (const season of await seasonsHolding(ctx, [fileId]))
    for (const job of await jobsOfSeason(ctx, season)) {
      if (!awaitsAWorker(job) || job.payload?.class !== 'markers') continue;
      const files = job.payload.files.map((file) => (file.fileId === fileId ? { ...file, path } : file));
      await ctx.db.patch(job._id, { payload: { ...job.payload, files } });
    }
}

export async function markWatchedInsideCreditsOf(ctx: MutationCtx, file: Doc<'files'>): Promise<void> {
  for (const unit of await activeUnitsOfFile(ctx, file._id)) {
    const { credits } = await markersOf(ctx, unit._id, file);
    if (credits) await creditsFound(ctx, unit._id, credits);
  }
}

async function store(ctx: MutationCtx, file: Doc<'files'>, markers: Markers): Promise<void> {
  const nothingFound = !markers.intro && !markers.credits;
  await ctx.db.patch(file._id, { markers: nothingFound ? undefined : markers });
  const hadCredits = file.markers?.credits !== undefined;
  if (!hadCredits) await markWatchedInsideCreditsOf(ctx, { ...file, markers });
}

export async function markersEnded(ctx: MutationCtx, job: Doc<'jobs'>, reports: MarkersResult['files']): Promise<void> {
  const { workId, season, seasonAskedAgain, payload } = job;
  if (!workId || payload?.class !== 'markers') return;
  const examined = new Map(payload.files.map((file) => [file.fileId, file]));
  const reported = new Map(reports.map(({ fileId, markers }) => [fileId, markers]));
  let movedBeforeItWasRead = false;
  for (const file of await primariesOf(ctx, { workId, season })) {
    const before = examined.get(file._id);
    if (before?.inode !== file.inode) continue;
    const markers = reported.get(file._id);
    if (markers) await store(ctx, file, markers);
    else if (before.needsMarkers && before.path !== file.path) movedBeforeItWasRead = true;
  }
  if (seasonAskedAgain || movedBeforeItWasRead) await ctx.scheduler.runAfter(0, internal.pipeline.markers.queueSeason, { workId, season });
}

export async function cancelMarkersJobs(ctx: MutationCtx, workId: Id<'works'>): Promise<Id<'jobs'>[]> {
  const jobs = await ctx.db
    .query('jobs')
    .withIndex('by_work_season', (q) => q.eq('workId', workId))
    .collect();
  for (const job of jobs) await cancelJob(ctx, job._id);
  return jobs.map((job) => job._id);
}
