// Preparation: decided after a
// run's import and run outside the run. `decide` writes `fits` and starts a
// Rendition for a downloaded file; `start` enqueues the `prepare` job with its
// priority; `recomputeFits` follows a profile edit; `prepared` and
// `prepareEnded` record the job's end.
import {
  compare,
  DEFAULT_LIMITS,
  type FailureCode,
  type JobResult,
  languageName,
  ORIGINAL_RESTORED,
  type PreparePayload,
  RESTORE_QUEUED,
  type RenditionReason,
  type TargetFormat,
} from '@omnarr/contracts';
import { v } from 'convex/values';

import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { enqueueJob, enqueueWith } from '../jobs/queue';
import { recomputeUnits } from '../lib/derivedState';
import { appendEvent } from '../lib/events';
import { raiseIssue, resolveIssuesForUnit } from '../lib/issues';
import { cancelRendition, live, pendingPreparationsOf, pendingRenditionsOf, withJobs } from '../lib/renditions';
import { transition } from '../lib/stateMachine';
import { resolveFileMissingOnceAFileOfItPlays } from '../library/missingFiles';
import { activeLinksOf, activeUnitsOfFile, baseNameOf, folderOf, namedUnits, namingContextOf, unitsRetitled } from '../library/naming';
import { sameTarget } from '../playback/profiles';
import { targetOf } from '../playback/target';
import { contextOf, twinIn } from './fileContext';
import { releaseRungsOfOtherPrimaries, syncRungs, syncRungsOfUnits } from './ladder';
import { checkSeasonsOf, markWatchedInsideCreditsOf } from './markers';

/** Pages of `recomputeFits` and `prepareAll`. */
const PAGE = 100;

const ids = (units: Doc<'units'>[]) => units.map((unit) => unit._id);

/** An upgrade import's file waiting for its preparation, under `staging/held/<jobId>/`. */
export const isHeld = (path: string): boolean => path.startsWith('/data/staging/held/');

export const originalsTwin = (library: Pick<Doc<'libraries'>, 'rootPath' | 'kind'>, folder: string): string => twinIn('originals', library, folder);

/** The library twin of a folder under the originals tree: where a kept original's prepared copy goes. */
function libraryTwin(library: Pick<Doc<'libraries'>, 'rootPath' | 'kind'>, folder: string): string {
  const root = library.rootPath.replace(/\/+$/, '');
  const originals = originalsTwin(library, root);
  if (folder === originals || folder.startsWith(`${originals}/`)) return `${root}${folder.slice(originals.length)}`;
  return folder;
}

/** Writes `fits` on every version of the file; returns whether any changed. */
async function writeFits(ctx: MutationCtx, fileId: Id<'files'>, fits: boolean): Promise<boolean> {
  const versions = await ctx.db
    .query('fileVersions')
    .withIndex('by_file', (q) => q.eq('fileId', fileId))
    .collect();
  let changed = false;
  for (const version of versions)
    if (version.fits !== fits) {
      await ctx.db.patch(version._id, { fits });
      changed = true;
    }
  return changed;
}

/**
 * Called by `steps.finish` for each new source file:
 * `fits` from the comparison with the library's target, the Units
 * recomputed, and for a downloaded (or prepared) file with steps a Rendition
 * started. A scanned file stops at `fits`; it is prepared on demand only.
 */
export async function decide(ctx: MutationCtx, sourceFileId: Id<'files'>): Promise<void> {
  const context = await contextOf(ctx, sourceFileId);
  if (!context?.file.probe) return;
  const comparison = compare(context.file.probe, await targetOf(ctx, context.library._id));
  await writeFits(ctx, sourceFileId, comparison.fits);
  await recomputeUnits(ctx, ids(context.units));
  const needsPreparing = !comparison.fits && context.file.origin !== 'scan';
  if (needsPreparing) await start(ctx, sourceFileId, 'import');
  else await syncRungs(ctx, sourceFileId, 'import');
}

async function pendingRenditions(ctx: QueryCtx, fileId: Id<'files'>): Promise<{ rendition: Doc<'renditions'>; job: Doc<'jobs'> | null }[]> {
  return await withJobs(ctx, await pendingPreparationsOf(ctx, fileId).collect());
}

/** The target a pending Rendition's job prepares for, from its payload. */
const targetOfJob = (job: Doc<'jobs'>): TargetFormat | undefined => (job.payload?.class === 'prepare' ? job.payload.target : undefined);

/** `group × 2 + (video ? 1 : 0)`: within a group, files with no video step first. */
export const priorityOf = (reason: RenditionReason, steps: readonly string[]): number =>
  DEFAULT_LIMITS.prepareGroups[reason] * 2 + (steps.includes('video') ? 1 : 0);

/** The first primary of the Units that is another file than `fileId`: what a kept original's output replaces. */
async function primaryBesides(ctx: QueryCtx, units: Doc<'units'>[], fileId: Id<'files'>): Promise<Doc<'files'> | null> {
  for (const unit of units)
    for (const version of await versionsOf(ctx, unit._id)) {
      if (version.kind !== 'primary' || version.fileId === fileId) continue;
      const file = await ctx.db.get(version.fileId);
      if (file && file.missingSince === undefined) return file;
    }
  return null;
}

/**
 * Starts preparing a source file: cancels its pending
 * Rendition for the same profile, enqueues the `prepare` job with its
 * priority and the Rendition it serves, and recomputes the Units. A kept
 * original that fits is restored by the same job, with no steps;
 * a kept original's job names the Unit's current primary it replaces.
 * Returns the Rendition, or null when the file has no probe or, not being a
 * kept original, already fits.
 */
export async function start(ctx: MutationCtx, sourceFileId: Id<'files'>, reason: RenditionReason): Promise<Id<'renditions'> | null> {
  const context = await contextOf(ctx, sourceFileId);
  if (!context?.file.probe) return null;
  const { file, units, work, library, profile } = context;
  const target = await targetOf(ctx, library._id);
  const { steps } = compare(file.probe!, target);
  const kept = (
    await ctx.db
      .query('fileVersions')
      .withIndex('by_file', (q) => q.eq('fileId', sourceFileId))
      .collect()
  ).some((version) => version.kind === 'original');
  const restore = steps.length === 0;
  if (restore && !kept) return null;
  // A held upgrade file replaces the primary that plays, as a kept original's output does.
  const held = isHeld(file.path);
  const replaced = kept || held ? await primaryBesides(ctx, units, sourceFileId) : null;
  const outputWouldBeTheHeldFolder = held && !replaced;
  if (outputWouldBeTheHeldFolder) return null;

  for (const { rendition } of await pendingRenditions(ctx, sourceFileId))
    if (rendition.playbackProfileId === profile._id) await cancelRendition(ctx, rendition);

  const folder = folderOf(file.path);
  // A kept original lives under originals/: its prepared copy goes back to the library folder.
  // A held file's output goes where the primary it replaces is.
  const outputFolder = held && replaced ? folderOf(replaced.path) : libraryTwin(library, folder);
  const naming = file.keepsName ? undefined : await namingContextOf(ctx, work, file);
  let renditionId: Id<'renditions'> | undefined;
  // The key names the Rendition, which needs the job's ID: the job goes in under a key
  // no other job has, and gets its own once the Rendition exists.
  const { jobId } = await enqueueWith(
    ctx,
    { class: 'prepare', idempotencyKey: `${sourceFileId}:prepare:new`, priority: priorityOf(reason, steps) },
    async (jobId): Promise<PreparePayload> => {
      renditionId = await ctx.db.insert('renditions', { sourceFileId, jobId, playbackProfileId: profile._id, steps, reason, state: 'pending' });
      return {
        class: 'prepare',
        renditionId,
        sourceFileId,
        sourcePath: file.path,
        sourceInode: file.inode,
        targetProfileId: profile._id,
        target,
        disposition: profile.keepOriginal ? 'keep' : 'replace',
        naming: naming ?? { keepBaseName: baseNameOf(file.path) },
        units: await namedUnits(ctx, work, units),
        outputFolder,
        originalsFolder: originalsTwin(library, outputFolder),
        ...(replaced && !held ? { replacesPath: replaced.path } : {}),
      };
    },
  );
  await ctx.db.patch(jobId, { idempotencyKey: `${renditionId}:prepare`, renditionId });
  for (const unit of units)
    await appendEvent(ctx, {
      unitId: unit._id,
      stage: 'prepare',
      kind: 'stageStarted',
      message: restore ? RESTORE_QUEUED : `Preparation queued: ${steps.join(', ')}.`,
      data: { entity: 'rendition', entityId: renditionId!, jobId },
    });
  await recomputeUnits(ctx, ids(units));
  return renditionId!;
}

/** A Unit's versions by kind. */
async function versionsOf(ctx: QueryCtx, unitId: Id<'units'>): Promise<Doc<'fileVersions'>[]> {
  return await ctx.db
    .query('fileVersions')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .collect();
}

/**
 * The file a Unit is prepared from: its kept `original` when there
 * is one, else its current `primary`, which may be an earlier prepared file.
 */
export async function sourceForUnit(ctx: QueryCtx, unitId: Id<'units'>): Promise<Id<'files'> | null> {
  const versions = await versionsOf(ctx, unitId);
  return (versions.find((version) => version.kind === 'original') ?? versions.find((version) => version.kind === 'primary'))?.fileId ?? null;
}

/**
 * After a profile edit, one page of the profile's versions:
 * `fits` rewritten and the Units recomputed; a file that fits again loses
 * its pending Renditions; a downloaded or prepared primary that no longer
 * fits is prepared once per file from its source, unless a pending Rendition
 * already has this target. One with another target is restarted in its own
 * group, never a lower one. Scanned files are left as they are.
 */
async function recomputeFitsPage(ctx: MutationCtx, playbackProfileId: Id<'playbackProfiles'>, cursor: string | null): Promise<void> {
  const library = (await ctx.db.query('libraries').collect()).find((row) => row.playbackProfileId === playbackProfileId);
  if (!library) return;
  const target = await targetOf(ctx, library._id);
  const page = await ctx.db
    .query('fileVersions')
    .withIndex('by_profile', (q) => q.eq('playbackProfileId', playbackProfileId))
    .paginate({ numItems: PAGE, cursor });
  const touched = new Set<Id<'units'>>();
  for (const version of page.page) {
    const file = await ctx.db.get(version.fileId);
    if (!file?.probe) continue;
    const fits = compare(file.probe, target).fits;
    if (version.fits !== fits) {
      await ctx.db.patch(version._id, { fits });
      touched.add(version.unitId);
    }
    if (version.kind !== 'primary') continue;
    const sourceId = (await sourceForUnit(ctx, version.unitId)) ?? file._id;
    const pending = [...(await pendingRenditions(ctx, file._id)), ...(sourceId === file._id ? [] : await pendingRenditions(ctx, sourceId))].filter(
      ({ rendition }) => rendition.playbackProfileId === playbackProfileId,
    );
    if (fits) {
      // A kept original that fits too is the better copy: it is restored, replacing the primary (author, 2026-11-18).
      const original = sourceId === file._id ? null : await ctx.db.get(sourceId);
      if (original?.probe && compare(original.probe, target).fits) {
        if (!pending.filter(live).some(({ job }) => sameTarget(targetOfJob(job), target))) await start(ctx, sourceId, 'profileEdit');
        continue;
      }
      for (const { rendition } of pending) await cancelRendition(ctx, rendition);
      continue;
    }
    if (file.origin === 'scan') continue;
    const running = pending.filter(live);
    if (running.some(({ job }) => sameTarget(targetOfJob(job), target))) continue;
    // A Rendition for another target keeps its group: an import's stays ahead of the edit's.
    const [earlier] = running;
    await start(ctx, sourceId, earlier ? earlier.rendition.reason : 'profileEdit');
  }
  await recomputeUnits(ctx, [...touched]);
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.pipeline.preparation.recomputeFits, { playbackProfileId, cursor: page.continueCursor });
}

/** `preparation.recomputeFits(profileId)`: 100 versions per mutation, each scheduling the next page. */
export const recomputeFits = internalMutation({
  args: { playbackProfileId: v.id('playbackProfiles'), cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { playbackProfileId, cursor }) => {
    await recomputeFitsPage(ctx, playbackProfileId, cursor ?? null);
    return null;
  },
});

/**
 * "Cancel preparation": every pending Rendition of the Unit's files, through
 * the job cancel. No Issue. Returns how many it cancelled.
 */
export async function cancelForUnit(ctx: MutationCtx, unitId: Id<'units'>): Promise<number> {
  const links = await ctx.db
    .query('fileUnits')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .collect();
  let cancelled = 0;
  for (const { fileId } of links)
    for (const rendition of await pendingRenditionsOf(ctx, fileId).collect()) {
      await cancelRendition(ctx, rendition);
      cancelled += 1;
    }
  await recomputeUnits(ctx, [unitId]);
  return cancelled;
}

/**
 * "Prepare all": one page of 100 of the Work's Units. Each whose
 * primary doesn't fit and has no pending Rendition is prepared from its
 * source with reason `bulk`, scanned files included, once per file. The next
 * page is scheduled. Returns how many it queued in this page.
 */
export async function prepareAllPage(ctx: MutationCtx, workId: Id<'works'>, cursor: string | null): Promise<number> {
  const page = await ctx.db
    .query('units')
    .withIndex('by_work', (q) => q.eq('workId', workId))
    .paginate({ numItems: PAGE, cursor });
  let queued = 0;
  for (const unit of page.page) {
    const versions = await versionsOf(ctx, unit._id);
    const primary = versions.find((version) => version.kind === 'primary');
    if (!primary || primary.fits) continue;
    const sourceId = (await sourceForUnit(ctx, unit._id))!;
    const pending = [...(await pendingRenditions(ctx, primary.fileId)), ...(sourceId === primary.fileId ? [] : await pendingRenditions(ctx, sourceId))];
    if (pending.length > 0) continue;
    if (await start(ctx, sourceId, 'bulk')) queued += 1;
  }
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.pipeline.preparation.prepareAll, { workId, cursor: page.continueCursor });
  return queued;
}

/** `preparation.prepareAll(workId, cursor?)`'s later pages. */
export const prepareAll = internalMutation({
  args: { workId: v.id('works'), cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { workId, cursor }) => {
    await prepareAllPage(ctx, workId, cursor ?? null);
    return null;
  },
});

type Dropped = Extract<JobResult, { class: 'prepare'; noChange: false }>['droppedTracks'];

/** The note for dropped image tracks: "Dropped 2 image subtitle tracks (English, English forced): OCR comes later". */
export function droppedNote(dropped: Dropped): string | undefined {
  if (dropped.length === 0) return undefined;
  const names = dropped.map((track) => {
    const language = languageName(track.language);
    return track.forced ? `${language} forced` : language;
  });
  return `Dropped ${dropped.length} image subtitle track${dropped.length === 1 ? '' : 's'} (${names.join(', ')}): OCR comes later`;
}

async function removeVersions(ctx: MutationCtx, fileId: Id<'files'>): Promise<void> {
  const versions = await ctx.db
    .query('fileVersions')
    .withIndex('by_file', (q) => q.eq('fileId', fileId))
    .collect();
  for (const version of versions) await ctx.db.delete(version._id);
  for (const link of await ctx.db
    .query('fileUnits')
    .withIndex('by_file', (q) => q.eq('fileId', fileId))
    .collect())
    await ctx.db.delete(link._id);
  await ctx.db.delete(fileId);
}

async function keepOnUpgrade(ctx: QueryCtx, old: Doc<'files'>, unitId: Id<'units'>): Promise<boolean> {
  if (old.origin === 'scan') return true;
  if (old.everPlayed !== undefined) return old.everPlayed;
  const legacyWatch = await ctx.db
    .query('watchStates')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .first();
  return legacyWatch !== null;
}

type RetirementAction = 'keep' | 'swap' | 'delete';

async function retirementDecision(
  ctx: QueryCtx,
  version: Doc<'fileVersions'>,
  unitId: Id<'units'>,
  fileId: Id<'files'>,
  current: Doc<'files'> | null,
  replacesPath: string | undefined,
): Promise<{ action: RetirementAction; old: Doc<'files'> } | undefined> {
  if (version.fileId === fileId || (version.kind !== 'primary' && version.kind !== 'original')) return undefined;
  const old = await ctx.db.get(version.fileId);
  if (!old || (version.kind === 'original' && old.candidateId === current?.candidateId)) return undefined;
  const goneFromDiskSoItsShareMayOnlyBeDown = old.missingSince !== undefined;
  if (goneFromDiskSoItsShareMayOnlyBeDown) return undefined;
  if (version.kind === 'primary' && old.path === replacesPath) return { action: 'swap', old };
  const keep = (old.candidateId !== undefined && old.candidateId === current?.candidateId) || (await keepOnUpgrade(ctx, old, unitId));
  return { action: keep ? 'keep' : 'delete', old };
}

async function cancelPendingRenditions(ctx: MutationCtx, fileId: Id<'files'>): Promise<void> {
  for (const rendition of await pendingRenditionsOf(ctx, fileId).collect()) await cancelRendition(ctx, rendition);
}

async function applyRetirement(
  ctx: MutationCtx,
  {
    version,
    old,
    action,
    unitId,
    libraryId,
  }: { version: Doc<'fileVersions'>; old: Doc<'files'>; action: RetirementAction; unitId: Id<'units'>; libraryId: Id<'libraries'> },
): Promise<void> {
  const links = await activeLinksOf(ctx, old._id);
  const others = links.filter((link) => link.unitId !== unitId).map((link) => link.unitId);
  if (action === 'keep') {
    await ctx.db.patch(version._id, { kind: 'alternate' });
    if (others.length === 0) await cancelPendingRenditions(ctx, old._id);
    return;
  }
  await ctx.db.delete(version._id);
  for (const link of links) if (link.unitId === unitId) await ctx.db.delete(link._id);
  if (others.length > 0) {
    await unitsRetitled(ctx, others);
    return;
  }
  await cancelPendingRenditions(ctx, old._id);
  const retainedLink = await ctx.db
    .query('fileUnits')
    .withIndex('by_file', (q) => q.eq('fileId', old._id))
    .first();
  if (retainedLink) return;
  await ctx.db.delete(old._id);
  if (action === 'swap') return;
  const stillOwned = await ctx.db
    .query('files')
    .withIndex('by_path', (q) => q.eq('path', old.path))
    .first();
  if (!stillOwned)
    await enqueueJob(ctx, {
      payload: {
        class: 'maintenance',
        action: 'deleteLibraryFiles',
        paths: [old.path, ...(old.sidecars ?? []).map((sidecar) => sidecar.path)],
        libraryId,
        folders: [],
      },
      idempotencyKey: `deleteLibraryFiles:${old._id}`,
    });
}

export async function retireOldVersions(ctx: MutationCtx, unitId: Id<'units'>, fileId: Id<'files'>, replacesPath?: string): Promise<void> {
  const current = await ctx.db.get(fileId);
  const unit = await ctx.db.get(unitId);
  const work = unit && (await ctx.db.get(unit.workId));
  if (!work) return;
  for (const version of await versionsOf(ctx, unitId)) {
    const decision = await retirementDecision(ctx, version, unitId, fileId, current, replacesPath);
    if (decision) await applyRetirement(ctx, { version, ...decision, unitId, libraryId: work.libraryId });
  }
  await releaseRungsOfOtherPrimaries(ctx, unitId, fileId, work.libraryId);
}

export async function promoteToPrimary(
  ctx: MutationCtx,
  fileId: Id<'files'>,
  unitIds: readonly Id<'units'>[],
  options: { retireOld: boolean; rungReason?: RenditionReason; replacesPath?: string },
): Promise<void> {
  for (const unitId of unitIds) {
    if (options.retireOld) await retireOldVersions(ctx, unitId, fileId, options.replacesPath);
    await resolveFileMissingOnceAFileOfItPlays(ctx, unitId, fileId);
  }
  if (options.rungReason) await syncRungs(ctx, fileId, options.rungReason);
}

export async function prepared(ctx: MutationCtx, job: Doc<'jobs'>, result: Extract<JobResult, { class: 'prepare' }>): Promise<void> {
  if (job.payload?.class !== 'prepare') return;
  const payload = job.payload;
  const rendition = await ctx.db.get(payload.renditionId);
  const context = await contextOf(ctx, payload.sourceFileId);
  const done = async (message: string, patch: Partial<Doc<'renditions'>> = {}) => {
    if (rendition?.state !== 'pending') return;
    await ctx.db.patch(rendition._id, patch);
    await transition(ctx, 'rendition', rendition._id, 'done', { kind: 'stageFinished', message });
  };
  if (result.noChange) {
    await writeFits(ctx, payload.sourceFileId, true);
    await done('The file already fits: nothing to prepare.');
    if (!context) return;
    await recomputeUnits(ctx, ids(context.units));
    if (rendition) await syncRungsOfUnits(ctx, ids(context.units), rendition.reason);
    return;
  }
  if (!context) return await done('Prepared.');
  const { file: source, units } = context;

  let outputFileId: Id<'files'>;
  if (result.restored) {
    // A kept original that fits is back in the library: its own row is the output.
    outputFileId = source._id;
    await ctx.db.patch(source._id, {
      path: result.outputPath,
      sizeBytes: result.sizeBytes,
      inode: result.inode,
      probe: result.probe,
      sidecars: result.sidecars,
    });
    await done(ORIGINAL_RESTORED, { outputFileId, encoder: result.encoder });
  } else {
    outputFileId = await ctx.db.insert('files', {
      path: result.outputPath,
      sizeBytes: result.sizeBytes,
      inode: result.inode,
      probe: result.probe,
      origin: 'prepared',
      everPlayed: false,
      role: 'rendition',
      ...(source.release ? { release: source.release } : {}),
      ...(source.candidateId ? { candidateId: source.candidateId } : {}),
      ...(source.keepsName ? { keepsName: true } : {}),
      sidecars: result.sidecars,
    });
    const links = await activeLinksOf(ctx, source._id);
    for (const { unitId, part, partCount } of links) await ctx.db.insert('fileUnits', { fileId: outputFileId, unitId, part, partCount });

    // The Rendition's entry names what it did, and the image tracks it dropped.
    const note = droppedNote(result.droppedTracks);
    await done([`Prepared: ${result.steps.join(', ')}.`, note && `${note}.`].filter(Boolean).join(' '), { outputFileId, encoder: result.encoder });
  }

  if (result.restored) {
    for (const version of await ctx.db
      .query('fileVersions')
      .withIndex('by_file', (q) => q.eq('fileId', source._id))
      .collect()) {
      if (version.kind !== 'alternate') await ctx.db.patch(version._id, { kind: 'primary', fits: true, playbackProfileId: payload.targetProfileId });
    }
    await markWatchedInsideCreditsOf(ctx, source);
  } else if (result.originalPath) {
    await ctx.db.patch(source._id, { path: result.originalPath, sidecars: result.originalSidecars ?? [] });
    for (const version of await ctx.db
      .query('fileVersions')
      .withIndex('by_file', (q) => q.eq('fileId', source._id))
      .collect())
      if (version.kind !== 'alternate') await ctx.db.patch(version._id, { kind: 'original' });
  } else if (result.sourceRemoved) {
    await removeVersions(ctx, source._id);
    for (const other of await pendingRenditionsOf(ctx, source._id).collect()) await cancelRendition(ctx, other);
  }

  if (!result.restored) {
    for (const unit of units) {
      await ctx.db.insert('fileVersions', {
        unitId: unit._id,
        fileId: outputFileId,
        kind: 'primary',
        playbackProfileId: payload.targetProfileId,
        fits: true,
      });
    }
  }
  await promoteToPrimary(ctx, outputFileId, ids(units), {
    retireOld: true,
    rungReason: rendition?.reason ?? 'import',
    replacesPath: isHeld(source.path) ? undefined : payload.replacesPath,
  });
  await checkSeasonsOf(ctx, [outputFileId]);
  for (const unit of units) await resolveIssuesForUnit(ctx, unit._id, ['transcodeFailed']);
  await recomputeUnits(ctx, ids(units));
}

/**
 * A held upgrade file whose preparation failed or was cancelled:
 * the staged source goes, rows and held folder, and nothing is raised, since
 * the old primary still plays. The release isn't blocklisted.
 */
async function heldEnded(
  ctx: MutationCtx,
  job: Doc<'jobs'>,
  rendition: Doc<'renditions'>,
  source: Doc<'files'>,
  outcome: 'failed' | 'cancelled',
): Promise<void> {
  const units = await activeUnitsOfFile(ctx, source._id);
  const message =
    outcome === 'failed' ? 'Preparing the upgrade failed. The current file stays, and the upgrade file was removed.' : 'Preparation of the upgrade cancelled.';
  await transition(ctx, 'rendition', rendition._id, outcome, {
    kind: outcome === 'failed' ? 'stageFailed' : 'cancelled',
    message,
    ...(outcome === 'failed' && job.lastError ? { detail: job.lastError } : {}),
  });
  const work = units[0] && (await ctx.db.get(units[0].workId));
  if (work)
    await enqueueJob(ctx, {
      payload: { class: 'maintenance', action: 'deleteLibraryFiles', paths: [folderOf(source.path)], libraryId: work.libraryId, folders: [] },
      idempotencyKey: `deleteLibraryFiles:${source._id}`,
    });
  await removeVersions(ctx, source._id);
  await recomputeUnits(ctx, ids(units));
  if (outcome === 'failed') await syncRungsOfUnits(ctx, ids(units), rendition.reason);
}

/**
 * `applyEnd`'s prepare branch: a terminal failure moves
 * the Rendition to `failed` and raises `transcodeFailed` (`pipelineError`
 * for that code) for each Unit of the source, with the failure's detail; the
 * artifact is already on the job. A cancel, or an expired lease with a
 * cancel asked, moves it to `cancelled` and raises nothing. `detail` is the
 * failure's `lastError`; without it, the job's last recorded one.
 */
export async function prepareEnded(
  ctx: MutationCtx,
  job: Doc<'jobs'>,
  outcome: 'failed' | 'cancelled',
  failureCode?: FailureCode,
  detail?: string,
): Promise<void> {
  if (job.payload?.class !== 'prepare') return;
  const rendition = await ctx.db.get(job.payload.renditionId);
  if (rendition?.state !== 'pending') return;
  const source = await ctx.db.get(rendition.sourceFileId);
  if (source && isHeld(source.path)) return await heldEnded(ctx, job, rendition, source, outcome);
  if (outcome === 'cancelled') {
    await transition(ctx, 'rendition', rendition._id, 'cancelled', { kind: 'cancelled', message: 'Preparation cancelled.' });
    return;
  }
  const lastError = detail ?? job.lastError;
  await transition(ctx, 'rendition', rendition._id, 'failed', {
    kind: 'stageFailed',
    message: 'Preparation failed. The original stays playable.',
    ...(failureCode ? { failureCode } : {}),
    ...(lastError ? { detail: lastError } : {}),
  });
  const units = await activeUnitsOfFile(ctx, rendition.sourceFileId);
  const code: FailureCode = failureCode === 'pipelineError' ? 'pipelineError' : 'transcodeFailed';
  for (const unit of units) await raiseIssue(ctx, { code, unitId: unit._id, jobId: job._id, ...(lastError ? { detail: lastError } : {}) });
  await recomputeUnits(ctx, ids(units));
  await syncRungsOfUnits(ctx, ids(units), rendition.reason);
}
