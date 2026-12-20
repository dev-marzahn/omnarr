import {
  compare,
  DEFAULT_LIMITS,
  type FailureCode,
  heightLabel,
  type JobResult,
  type RenditionReason,
  type RungHeight,
  type RungPayload,
  rungsToMake,
  rungTarget,
} from '@omnarr/contracts';
import { v } from 'convex/values';

import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { enqueueJob, enqueueWith } from '../jobs/queue';
import { appendEvent } from '../lib/events';
import { raiseIssue, resolveIssuesForUnit } from '../lib/issues';
import { cancelRendition, live, pendingPreparationsOf, pendingRungsOf, withJobs } from '../lib/renditions';
import { transition } from '../lib/stateMachine';
import { baseNameOf, filesUnder, folderOf, activeUnitsOfFile } from '../library/naming';
import { primaryVersionsOf } from '../library/primary';
import { targetOf } from '../playback/target';
import { contextOf, type FileContext, ladderRootOf, twinIn } from './fileContext';

const PAGE = 100;

type RungVersion = Extract<Doc<'fileVersions'>, { kind: 'rung' }>;
type RungResult = Extract<JobResult, { class: 'rung' }>;
type WantedRung = { height: RungHeight; steps: Doc<'renditions'>['steps'] };

const isRung = (version: Doc<'fileVersions'>): version is RungVersion => version.kind === 'rung';

export const rungPathOf = (library: Pick<Doc<'libraries'>, 'rootPath' | 'kind'>, primaryPath: string, height: RungHeight): string =>
  `${twinIn('ladder', library, folderOf(primaryPath))}/${baseNameOf(primaryPath)} - ${height}p.mp4`;

const versionsOfFile = (ctx: QueryCtx, fileId: Id<'files'>) =>
  ctx.db
    .query('fileVersions')
    .withIndex('by_file', (q) => q.eq('fileId', fileId))
    .collect();

async function isPrimary(ctx: QueryCtx, fileId: Id<'files'>): Promise<boolean> {
  return (await versionsOfFile(ctx, fileId)).some((version) => version.kind === 'primary');
}

async function preparingAnyFileOf(ctx: QueryCtx, units: Doc<'units'>[]): Promise<boolean> {
  for (const unit of units)
    for (const { fileId } of await ctx.db
      .query('fileUnits')
      .withIndex('by_unit', (q) => q.eq('unitId', unit._id))
      .collect())
      if (await pendingPreparationsOf(ctx, fileId).first()) return true;
  return false;
}

async function wantedRungsOf(ctx: QueryCtx, { file, profile }: FileContext): Promise<WantedRung[]> {
  const { probe } = file;
  if (!probe || !(await isPrimary(ctx, file._id))) return [];
  return rungsToMake(probe, profile.rungs ?? []).map((height) => ({ height, steps: compare(probe, rungTarget(height)).steps }));
}

type MadeRung = { fileId: Id<'files'>; path: string | undefined; height: RungHeight };

async function madeRungsOf(ctx: QueryCtx, primaryFileId: Id<'files'>, profileId: Id<'playbackProfiles'>): Promise<MadeRung[]> {
  const versions = await ctx.db
    .query('fileVersions')
    .withIndex('by_primary', (q) => q.eq('primaryFileId', primaryFileId).eq('playbackProfileId', profileId))
    .collect();
  const heights = new Map(versions.filter(isRung).map((version) => [version.fileId, version.height]));
  return await Promise.all([...heights].map(async ([fileId, height]) => ({ fileId, path: (await ctx.db.get(fileId))?.path, height })));
}

const outputPathOf = (job: Doc<'jobs'>): string | undefined => (job.payload?.class === 'rung' ? job.payload.outputPath : undefined);

async function deleteRungFile(ctx: MutationCtx, fileId: Id<'files'>, libraryId: Id<'libraries'>): Promise<void> {
  for (const version of await versionsOfFile(ctx, fileId)) await ctx.db.delete(version._id);
  const file = await ctx.db.get(fileId);
  if (!file) return;
  await enqueueJob(ctx, {
    payload: {
      class: 'maintenance',
      action: 'deleteLibraryFiles',
      paths: [file.path],
      libraryId,
      folders: [],
      onlyIfStill: [{ path: file.path, inode: file.inode }],
    },
    idempotencyKey: `deleteLibraryFiles:${fileId}`,
  });
  await ctx.db.delete(fileId);
}

async function queueRung(
  ctx: MutationCtx,
  { file, units, library, profile }: FileContext,
  { height, steps }: WantedRung,
  reason: RenditionReason,
): Promise<void> {
  let renditionId: Id<'renditions'> | undefined;
  const { jobId } = await enqueueWith(
    ctx,
    { class: 'rung', idempotencyKey: `${file._id}:rung:${height}:new`, priority: DEFAULT_LIMITS.prepareGroups[reason] },
    async (jobId): Promise<RungPayload> => {
      renditionId = await ctx.db.insert('renditions', {
        sourceFileId: file._id,
        jobId,
        playbackProfileId: profile._id,
        steps,
        reason,
        state: 'pending',
        rungHeight: height,
      });
      return {
        class: 'rung',
        renditionId,
        sourceFileId: file._id,
        sourcePath: file.path,
        sourceInode: file.inode,
        target: rungTarget(height),
        height,
        outputPath: rungPathOf(library, file.path, height),
      };
    },
  );
  if (!renditionId) return;
  await ctx.db.patch(jobId, { idempotencyKey: `${renditionId}:rung`, renditionId });
  for (const unit of units)
    await appendEvent(ctx, {
      unitId: unit._id,
      stage: 'prepare',
      kind: 'stageStarted',
      message: `${heightLabel(height)} Rung queued.`,
      data: { entity: 'rendition', entityId: renditionId, jobId },
    });
}

export async function syncRungs(ctx: MutationCtx, primaryFileId: Id<'files'>, reason: RenditionReason): Promise<number> {
  const context = await contextOf(ctx, primaryFileId);
  if (!context || (await preparingAnyFileOf(ctx, context.units))) return 0;
  const pending = (await withJobs(ctx, await pendingRungsOf(ctx, primaryFileId).collect())).filter(live);
  if (context.file.missingSince !== undefined) {
    for (const { rendition } of pending) await cancelRendition(ctx, rendition);
    return 0;
  }
  const wanted = await wantedRungsOf(ctx, context);
  const wantedAt = (height: RungHeight | undefined, path: string | undefined) =>
    wanted.some((rung) => rung.height === height && rungPathOf(context.library, context.file.path, rung.height) === path);
  const [keptMade, unwantedMade] = partition(await madeRungsOf(ctx, primaryFileId, context.profile._id), ({ path, height }) => wantedAt(height, path));
  for (const { fileId } of unwantedMade) await deleteRungFile(ctx, fileId, context.library._id);
  const [keptPending, unwantedPending] = partition(
    pending,
    ({ rendition, job }) => rendition.playbackProfileId === context.profile._id && wantedAt(rendition.rungHeight, outputPathOf(job)),
  );
  for (const { rendition } of unwantedPending) await cancelRendition(ctx, rendition);
  const underWay = [...keptMade.map(({ height }) => height), ...keptPending.flatMap(({ rendition }) => rendition.rungHeight ?? [])];
  const missing = wanted.filter((rung) => !underWay.includes(rung.height));
  for (const rung of missing) await queueRung(ctx, context, rung, reason);
  return missing.length;
}

function partition<T>(items: T[], keep: (item: T) => boolean): [T[], T[]] {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const item of items) (keep(item) ? kept : dropped).push(item);
  return [kept, dropped];
}

export async function syncRungsOfUnits(ctx: MutationCtx, unitIds: Id<'units'>[], reason: RenditionReason): Promise<void> {
  const primaries = new Set<Id<'files'>>();
  for (const unitId of unitIds) for (const { fileId } of await primaryVersionsOf(ctx, unitId)) primaries.add(fileId);
  for (const fileId of primaries) await syncRungs(ctx, fileId, reason);
}

export async function retryRung(ctx: MutationCtx, job: Doc<'jobs'>): Promise<boolean> {
  const rendition = job.renditionId && (await ctx.db.get(job.renditionId));
  return !!rendition && (await syncRungs(ctx, rendition.sourceFileId, 'retry')) > 0;
}

export async function releaseRungsOfOtherPrimaries(
  ctx: MutationCtx,
  unitId: Id<'units'>,
  primaryFileId: Id<'files'>,
  libraryId: Id<'libraries'>,
): Promise<void> {
  const versions = await ctx.db
    .query('fileVersions')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .collect();
  for (const version of versions.filter(isRung)) {
    if (version.primaryFileId === primaryFileId) continue;
    await ctx.db.delete(version._id);
    const lastUnitLetGo = (await versionsOfFile(ctx, version.fileId)).length === 0;
    if (lastUnitLetGo) await deleteRungFile(ctx, version.fileId, libraryId);
  }
}

async function libraryWhoseLadderHolds(ctx: QueryCtx, path: string): Promise<Doc<'libraries'> | null> {
  return (await ctx.db.query('libraries').collect()).find((library) => path.startsWith(`${ladderRootOf(library)}/`)) ?? null;
}

async function anotherRungClaimsThePath(ctx: QueryCtx, rendition: Doc<'renditions'>, path: string): Promise<boolean> {
  const recorded = await ctx.db
    .query('files')
    .withIndex('by_path', (q) => q.eq('path', path))
    .first();
  if (recorded) return true;
  const pending = (await withJobs(ctx, await pendingRungsOf(ctx, rendition.sourceFileId).collect())).filter(live);
  return pending.some(({ rendition: other, job }) => other._id !== rendition._id && outputPathOf(job) === path);
}

async function deleteUnclaimedOutput(ctx: MutationCtx, rendition: Doc<'renditions'>, outputPath: string): Promise<void> {
  const library = await libraryWhoseLadderHolds(ctx, outputPath);
  if (library && !(await anotherRungClaimsThePath(ctx, rendition, outputPath)))
    await enqueueJob(ctx, {
      payload: { class: 'maintenance', action: 'deleteLibraryFiles', paths: [outputPath], libraryId: library._id, folders: [] },
      idempotencyKey: `deleteLibraryFiles:rung:${rendition._id}`,
    });
}

async function discardOutput(ctx: MutationCtx, rendition: Doc<'renditions'>, result: RungResult): Promise<void> {
  await deleteUnclaimedOutput(ctx, rendition, result.outputPath);
  if (rendition.state === 'pending')
    await transition(ctx, 'rendition', rendition._id, 'cancelled', { kind: 'cancelled', message: 'The Rung is no longer wanted: removed.' });
}

const RUNG_FAILURE_CODES: FailureCode[] = ['transcodeFailed', 'pipelineError'];

async function resolveRungFailures(ctx: MutationCtx, unitId: Id<'units'>): Promise<void> {
  const open = await ctx.db
    .query('issues')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .filter((q) => q.eq(q.field('state'), 'open'))
    .collect();
  const rungFailures = new Set<Id<'issues'>>();
  for (const issue of open)
    if (issue.failureCode && RUNG_FAILURE_CODES.includes(issue.failureCode) && issue.jobId && (await ctx.db.get(issue.jobId))?.class === 'rung')
      rungFailures.add(issue._id);
  if (rungFailures.size > 0) await resolveIssuesForUnit(ctx, unitId, (issue) => rungFailures.has(issue._id));
}

export async function rungMade(ctx: MutationCtx, job: Doc<'jobs'>, result: RungResult): Promise<void> {
  if (job.payload?.class !== 'rung') return;
  const { renditionId, sourceFileId, height } = job.payload;
  const rendition = await ctx.db.get(renditionId);
  if (!rendition) return;
  const context = await contextOf(ctx, sourceFileId);
  const wanted =
    !job.cancelRequested &&
    rendition.state === 'pending' &&
    context !== null &&
    rendition.playbackProfileId === context.profile._id &&
    (await wantedRungsOf(ctx, context)).some((rung) => rung.height === height);
  if (!wanted || !context) return await discardOutput(ctx, rendition, result);
  const { units, library, profile } = context;
  const fileId = await ctx.db.insert('files', {
    path: result.outputPath,
    sizeBytes: result.sizeBytes,
    inode: result.inode,
    probe: result.probe,
    origin: 'prepared',
    role: 'rendition',
  });
  const fits = compare(result.probe, await targetOf(ctx, library._id)).fits;
  for (const unit of units)
    await ctx.db.insert('fileVersions', { unitId: unit._id, fileId, kind: 'rung', height, primaryFileId: sourceFileId, playbackProfileId: profile._id, fits });
  await ctx.db.patch(renditionId, { outputFileId: fileId });
  await transition(ctx, 'rendition', renditionId, 'done', { kind: 'stageFinished', message: `${heightLabel(height)} Rung ready.` });
  for (const unit of units) await resolveRungFailures(ctx, unit._id);
}

export async function rungEnded(
  ctx: MutationCtx,
  job: Doc<'jobs'>,
  outcome: 'failed' | 'cancelled',
  failureCode?: FailureCode,
  detail?: string,
): Promise<void> {
  if (job.payload?.class !== 'rung') return;
  const rendition = await ctx.db.get(job.payload.renditionId);
  if (rendition?.state !== 'pending') return;
  const rung = `${heightLabel(job.payload.height)} Rung`;
  if (outcome === 'cancelled') {
    await transition(ctx, 'rendition', rendition._id, 'cancelled', { kind: 'cancelled', message: `Preparing the ${rung} cancelled.` });
    return;
  }
  await deleteUnclaimedOutput(ctx, rendition, job.payload.outputPath);
  const lastError = detail ?? job.lastError;
  await transition(ctx, 'rendition', rendition._id, 'failed', {
    kind: 'stageFailed',
    message: `Preparing the ${rung} failed. The file still plays.`,
    ...(failureCode ? { failureCode } : {}),
    ...(lastError ? { detail: lastError } : {}),
  });
  const code: FailureCode = failureCode === 'pipelineError' ? 'pipelineError' : 'transcodeFailed';
  const issueDetail = lastError ? `Preparing the ${rung} failed: ${lastError}` : `Preparing the ${rung} failed.`;
  for (const unit of await activeUnitsOfFile(ctx, rendition.sourceFileId))
    await raiseIssue(ctx, { code, unitId: unit._id, jobId: job._id, detail: issueDetail });
}

export async function replaceMissingRung(ctx: MutationCtx, file: Doc<'files'>): Promise<boolean> {
  const rungVersions = (await versionsOfFile(ctx, file._id)).filter(isRung);
  if (rungVersions.length === 0) return false;
  for (const version of rungVersions) await ctx.db.delete(version._id);
  await ctx.db.delete(file._id);
  for (const primaryFileId of new Set(rungVersions.map((version) => version.primaryFileId))) await syncRungs(ctx, primaryFileId, 'retry');
  return true;
}

async function rungsGonePage(ctx: MutationCtx, folder: string, checkQueuedAt: number, cursor: string | null): Promise<void> {
  const page = await filesUnder(ctx, folder).paginate({ numItems: PAGE, cursor });
  const recordedBeforeTheCheckWasQueued = page.page.filter((file) => file._creationTime < checkQueuedAt);
  for (const file of recordedBeforeTheCheckWasQueued) await replaceMissingRung(ctx, file);
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.pipeline.ladder.rungsGone, { folder, checkQueuedAt, cursor: page.continueCursor });
}

export const rungsGone = internalMutation({
  args: { folder: v.string(), checkQueuedAt: v.number(), cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { folder, checkQueuedAt, cursor }) => {
    await rungsGonePage(ctx, folder, checkQueuedAt, cursor ?? null);
    return null;
  },
});

export async function dropRungsUnder(ctx: MutationCtx, folder: string, checkQueuedAt: number): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.pipeline.ladder.rungsGone, { folder, checkQueuedAt });
}

async function rungsChangedPage(ctx: MutationCtx, playbackProfileId: Id<'playbackProfiles'>, cursor: string | null): Promise<void> {
  const page = await ctx.db
    .query('fileVersions')
    .withIndex('by_profile', (q) => q.eq('playbackProfileId', playbackProfileId))
    .paginate({ numItems: PAGE, cursor });
  const primaries = new Set(page.page.filter((version) => version.kind === 'primary').map((version) => version.fileId));
  for (const fileId of primaries) await syncRungs(ctx, fileId, 'profileEdit');
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.pipeline.ladder.rungsChanged, { playbackProfileId, cursor: page.continueCursor });
}

export const rungsChanged = internalMutation({
  args: { playbackProfileId: v.id('playbackProfiles'), cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { playbackProfileId, cursor }) => {
    await rungsChangedPage(ctx, playbackProfileId, cursor ?? null);
    return null;
  },
});
