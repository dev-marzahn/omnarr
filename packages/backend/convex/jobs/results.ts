// What a job's end and a download report do to the entities they serve
//. Each handler applies its transitions through
// `transition()`; the job's event is sent after it, by queue.ts.
import { sendEvent } from '@dev-marzahn/convex-workflow-migrations';
import {
  clientKindOf,
  compare,
  downloadEventName,
  type DownloadReport,
  type FailureCode,
  type ItemLeftInClient,
  type JobEventValue,
  type JobPayload,
  type JobResult,
} from '@omnarr/contracts';

import { components, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { recordProviderTest } from '../downloadClients/store';
import { recomputeUnits } from '../lib/derivedState';
import { appendEvent } from '../lib/events';
import { workerError } from '../lib/functions';
import { raiseIssue } from '../lib/issues';
import { transition, unitsOfGrab } from '../lib/stateMachine';
import { linkUnits } from '../library/fileUnits';
import { checked, enqueueFileCheck } from '../library/missingFiles';
import { moved, renamed } from '../library/naming';
import { metadataPool } from '../metadata/pool';
import { rungEnded, rungMade } from '../pipeline/ladder';
import { checkSeasonsOf, markersEnded } from '../pipeline/markers';
import { isHeld, prepared, prepareEnded, promoteToPrimary } from '../pipeline/preparation';
import { targetOf } from '../playback/target';
import { recordWatchImportEnded, recordWatchImportResult } from '../watchImport/state';
import { enqueueJob } from './queue';

type ResultOf<C extends JobResult['class']> = Extract<JobResult, { class: C }>;

export async function downloadSubmitted(ctx: MutationCtx, job: Doc<'jobs'>, result: ResultOf<'download.submit'>): Promise<void> {
  if (job.payload?.class !== 'download.submit') return;
  const submit = job.payload;
  const download = await ctx.db.get(submit.downloadId);
  if (download) await ctx.db.patch(download._id, { clientRef: result.clientRef });
  const grab = await ctx.db.get(submit.grabId);
  if (!grab || grab.state === 'cancelled') await removeWhatTheSubmitMayHaveAdded(ctx, submit, result.clientRef);
  else if (grab.state === 'submitting')
    await transition(ctx, 'grab', grab._id, 'downloading', { kind: 'stageFinished', message: 'The download client accepted the release.' });
}

const STAGE_TEXT = { queued: 'Queued in the download client.', downloading: 'Downloading.', postProcessing: 'Repairing and unpacking.' } as const;

/**
 * A new client stage: no state change, but a `download` event, so repair and
 * unpack have start and end times on the timeline, and the Units follow it.
 */
export async function downloadProgress(ctx: MutationCtx, download: Doc<'downloads'>, report: DownloadReport[number]): Promise<void> {
  if (report.clientStage === undefined || report.clientStage === download.clientStage) {
    await ctx.db.patch(download._id, { clientStatus: report.clientStatus });
    return;
  }
  await ctx.db.patch(download._id, { clientStage: report.clientStage, clientStatus: report.clientStatus });
  await appendEvent(ctx, {
    grabId: download.grabId,
    stage: 'download',
    kind: 'stageStarted',
    message: STAGE_TEXT[report.clientStage],
    data: { entity: 'download', entityId: download._id, from: download.clientStage, to: report.clientStage },
  });
  await recomputeUnits(ctx, await unitsOfGrab(ctx, download.grabId));
}

const CLIENT_NAME = { nzbget: 'NZBGet', qbittorrent: 'qBittorrent' } as const;

/**
 * What an `unknownClientFailure` says: the client's raw status,
 * or that the item went missing (the reconciler reports the stage `missing`).
 */
export function unknownFailureDetail(download: Pick<Doc<'downloads'>, 'clientKind' | 'clientStatus'>): string {
  const client = CLIENT_NAME[download.clientKind];
  const stage = download.clientStatus?.stage;
  if (stage === undefined || stage === 'missing') return `The download is no longer listed in ${client}.`;
  return `${client} ended the download with status ${stage}.`;
}

/**
 * The download ended in its client. A completed one moves the Grab on to
 * importing; one deleted in the client ends the run as a cancel would.
 * Either way the run's download event is sent, once, and only while the
 * Grab still waits for it. A failure the worker has no code for is
 * `unknownClientFailure`, never a bad release, with the client's raw status
 * in the event.
 */
export async function downloadDone(
  ctx: MutationCtx,
  download: Doc<'downloads'>,
  report: DownloadReport[number] & { outcome: 'completed' | 'failed' | 'stalled' | 'removed' },
): Promise<void> {
  const grab = await ctx.db.get(download.grabId);
  if (download.state !== 'active') return;
  await ctx.db.patch(download._id, {
    clientStatus: report.clientStatus,
    ...(report.contentPath ? { contentPath: report.contentPath } : {}),
    // A completed torrent's private flag decides whether a failed Grab still seeds it out.
    ...(report.outcome === 'completed' && report.private !== undefined ? { private: report.private } : {}),
  });
  const failed = report.outcome === 'failed' || report.outcome === 'stalled';
  const failureCode: FailureCode | undefined = !failed
    ? undefined
    : (report.failureCode ?? (report.outcome === 'stalled' ? 'torrentStalled' : 'unknownClientFailure'));
  const unknown = failureCode === 'unknownClientFailure';
  const MESSAGES = {
    completed: 'The download finished.',
    failed: 'The download failed in the client.',
    stalled: 'The download stalled.',
    removed: 'The download was deleted in the client.',
  };
  await transition(ctx, 'download', download._id, report.outcome, {
    kind: report.outcome === 'completed' ? 'stageFinished' : report.outcome === 'removed' ? 'cancelled' : 'stageFailed',
    message: MESSAGES[report.outcome],
    ...(failureCode ? { failureCode } : {}),
    ...(unknown ? { detail: unknownFailureDetail({ clientKind: download.clientKind, clientStatus: report.clientStatus }) } : {}),
  });
  // A cancel already sent the download event.
  if (grab?.state !== 'downloading' || grab.cancelRequested || !grab.workflowId || !download.jobId) return;
  if (report.outcome === 'completed') await transition(ctx, 'grab', grab._id, 'importing', { kind: 'stageStarted', message: 'Importing the download.' });
  const outcome = report.outcome === 'completed' ? 'done' : report.outcome === 'removed' ? 'cancelled' : 'failed';
  const value: JobEventValue = { outcome, jobId: download.jobId, ...(failureCode ? { failureCode } : {}) };
  await sendEvent(ctx, components.workflow, { workflowId: grab.workflowId, name: downloadEventName(download._id), value });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** "14 days", "5 hours", "1 minute": the largest whole unit, for the seeding event. */
export function seedTimeText(ms: number): string {
  if (ms >= DAY) return plural(Math.floor(ms / DAY), 'day');
  if (ms >= HOUR) return plural(Math.floor(ms / HOUR), 'hour');
  return plural(Math.max(1, Math.floor(ms / MINUTE)), 'minute');
}

const FINAL_GRAB = new Set(['done', 'failed', 'cancelled']);

/**
 * A completed torrent's seeding ended: its goal was met
 * (`seedingDone`), or qBittorrent lost its files or the torrent
 * (`seedingLost`). Only once its Grab has ended, so import never loses its
 * source; while the Grab runs, the report is ignored and comes again on the
 * next pass. Then the torrent leaves the client under one key, so a
 * repeated report is harmless. Its data goes with it when the goal was met,
 * or when its Grab is `done`: a lost torrent in error can still have every
 * file on disk, and once it leaves the client nothing would remove them,
 * while a done Grab's library keeps its own hard link or copy. A lost
 * torrent of a failed or cancelled Grab keeps its data: a Grab that failed
 * on a system error (a share that dropped, which qBittorrent then reports as
 * missing files) was never imported, and "Retry this release" imports it
 * from there. No unit-scope Issue: every Unit already has its file. A
 * deleted Work changes nothing here.
 */
export async function seedingEnded(
  ctx: MutationCtx,
  download: Doc<'downloads'>,
  report: DownloadReport[number] & { outcome: 'seedingDone' | 'seedingLost' },
): Promise<void> {
  const grab = await ctx.db.get(download.grabId);
  if (grab && !FINAL_GRAB.has(grab.state)) return;
  const idempotencyKey = `removeDownload:${download._id}`;
  const asked = await ctx.db
    .query('jobs')
    .withIndex('by_idempotency_key', (q) => q.eq('idempotencyKey', idempotencyKey))
    .first();
  if (asked) return;
  const met = report.outcome === 'seedingDone';
  await ctx.db.patch(download._id, { clientStatus: report.clientStatus, ...(met ? { seedingDoneAt: Date.now() } : {}) });
  const message = met
    ? `Seeding goal met: ratio ${Number((report.seedRatio ?? 0).toFixed(2))}, ${seedTimeText(report.seedTimeMs ?? 0)}`
    : 'Seeding stopped: files missing';
  await appendEvent(ctx, { grabId: download.grabId, stage: 'download', kind: 'stageFinished', message, data: { entity: 'download', entityId: download._id } });
  if (!download.clientRef) return;
  await enqueueJob(ctx, {
    payload: {
      class: 'maintenance',
      action: 'removeDownload',
      downloadId: download._id,
      clientKind: download.clientKind,
      clientRef: download.clientRef,
      deleteData: met || grab?.state === 'done',
      correlationTag: download.correlationTag,
    },
    idempotencyKey,
    grabId: download.grabId,
  });
}

/** `S03E02`, or `the movie`, as the timeline names a Unit. */
const episodeLabel = (unit: { season?: number; episode?: number }) =>
  unit.season !== undefined && unit.episode !== undefined ? `S${pad(unit.season)}E${pad(unit.episode)}` : 'the movie';

export async function imported(ctx: MutationCtx, job: Doc<'jobs'>, result: ResultOf<'import'>): Promise<void> {
  if (!job.grabId || job.payload?.class !== 'import') return;
  const grab = (await ctx.db.get(job.grabId))!;
  const candidate = (await ctx.db.get(grab.candidateId))!;
  const attempt = (await ctx.db.get(candidate.searchAttemptId))!;
  const work = (await ctx.db.get(attempt.workId))!;
  const library = (await ctx.db.get(work.libraryId))!;
  const target = await targetOf(ctx, library._id);

  const importedUnits = new Set<Id<'units'>>();
  const newPrimaries: Id<'files'>[] = [];
  for (const file of result.files) {
    const fits = compare(file.probe, target).fits;
    const heldUpgrade = grab.kind === 'upgrade' && (isHeld(file.path) || !fits);
    const kind = heldUpgrade ? 'staged' : 'primary';
    const fileId = await ctx.db.insert('files', {
      path: file.path,
      sizeBytes: file.sizeBytes,
      inode: file.inode,
      probe: file.probe,
      origin: 'download',
      everPlayed: false,
      role: 'source',
      release: candidate.parsed,
      candidateId: candidate._id,
    });
    await linkUnits(ctx, fileId, file.unitIds);
    for (const unitId of file.unitIds) {
      await ctx.db.insert('fileVersions', { unitId, fileId, kind, playbackProfileId: library.playbackProfileId, fits });
      importedUnits.add(unitId);
    }
    if (kind === 'primary') {
      await promoteToPrimary(ctx, fileId, file.unitIds, { retireOld: grab.kind === 'upgrade' });
      newPrimaries.push(fileId);
    }
  }
  await checkSeasonsOf(ctx, newPrimaries);

  const expected = new Set(job.payload.expectedUnits.filter((unit) => !unit.optional).map((unit) => unit.unitId));
  const rows = await ctx.db
    .query('grabUnits')
    .withIndex('by_grab', (q) => q.eq('grabId', grab._id))
    .collect();
  for (const row of rows) {
    if (row.outcome !== 'pending') continue;
    if (importedUnits.has(row.unitId)) await ctx.db.patch(row._id, { outcome: 'imported' });
    else if (!expected.has(row.unitId)) await ctx.db.patch(row._id, { outcome: 'skipped' });
  }

  const importJob = await ctx.db.get(job.payload.importJobId);
  const importAs = new Set<string>(job.payload.importAs ?? []);
  const chosen = job.payload.expectedUnits.filter((unit) => importAs.has(unit.unitId));
  if (importJob?.state === 'pending')
    await transition(ctx, 'importJob', importJob._id, 'recorded', {
      kind: 'stageFinished',
      message:
        chosen.length > 0
          ? `Imported as ${chosen.map(episodeLabel).join(', ')}, as you chose.`
          : `Imported ${result.files.length} file${result.files.length === 1 ? '' : 's'}.`,
    });
  await recomputeUnits(ctx, [...importedUnits]);
}

const pad = (n: number | undefined) => (n === undefined ? '??' : String(n).padStart(2, '0'));

export async function maintenance(ctx: MutationCtx, job: Doc<'jobs'>, result: ResultOf<'maintenance'>): Promise<void> {
  if (result.action === 'testUsenetServer') return await recordProviderTest(ctx, job._id, result.outcome);
  if (job.payload?.class !== 'maintenance' || job.payload.action !== result.action) return;
  switch (job.payload.action) {
    case 'removeDownload': {
      const downloadId = job.payload.downloadId;
      const download = downloadId && (await ctx.db.get(downloadId));
      if (download && download.state !== 'removed')
        await transition(ctx, 'download', download._id, 'removed', { kind: 'stageFinished', message: 'Removed from the download client.' });
      return;
    }
    case 'buildSupportBundle':
      if (result.action === 'buildSupportBundle') await ctx.db.patch(job._id, { artifactStorageId: result.storageId });
      return;
    case 'renameLibraryFile':
      if (result.action === 'renameLibraryFile') await renamed(ctx, job, result);
      return;
    case 'moveLibraryFile':
      if (result.action === 'moveLibraryFile') await moved(ctx, job, result);
      return;
    case 'scanLibrary':
      if (result.action === 'scanLibrary') await scanRead(ctx, job.payload.scanRunId, result);
      return;
    case 'checkLibraryFiles':
      if (result.action === 'checkLibraryFiles') await checked(ctx, job.payload, job._creationTime, result);
      return;
  }
}

/** The scan's read is done: the run counts what the worker found and moves on to matching, in the metadata pool. */
async function scanRead(ctx: MutationCtx, scanRunId: Id<'scanRuns'>, result: Extract<ResultOf<'maintenance'>, { action: 'scanLibrary' }>): Promise<void> {
  const run = await ctx.db.get(scanRunId);
  if (run?.state !== 'reading') return;
  await ctx.db.patch(scanRunId, { state: 'matching', counts: { ...run.counts, read: result.found, tracked: result.found - result.untracked } });
  await metadataPool.enqueueAction(ctx, internal.scan.match.run, { scanRunId });
  await enqueueFileCheck(ctx);
}

/** Dispatches a completed job's result to its class's handler; the job's event is sent after it. */
export async function applyResult(ctx: MutationCtx, job: Doc<'jobs'>, result: JobResult): Promise<void> {
  if (result.class === 'download.submit') await downloadSubmitted(ctx, job, result);
  else if (result.class === 'import') await imported(ctx, job, result);
  else if (result.class === 'prepare') await prepared(ctx, job, result);
  else if (result.class === 'rung') await rungMade(ctx, job, result);
  else if (result.class === 'maintenance') await maintenance(ctx, job, result);
  else if (result.class === 'indexer') await indexerAnswered(ctx, job, result);
  else if (result.class === 'watchImport') await recordWatchImportResult(ctx, job._id, result);
  else if (result.class === 'markers') await markersEnded(ctx, job, result.files);
}

/**
 * An `indexer` job's answer is kept on the job for the relay, which
 * reads it and deletes the job. A search or RSS job answers `outcome`, a
 * test `test`; anything else is refused.
 */
async function indexerAnswered(ctx: MutationCtx, job: Doc<'jobs'>, result: ResultOf<'indexer'>): Promise<void> {
  const action = job.payload?.class === 'indexer' ? job.payload.action : undefined;
  const isTest = action === 'test' || action === 'testDraft';
  if (isTest ? !result.test : !result.outcome) throw workerError('invalidResult', { expected: `indexer/${action}` });
  await ctx.db.patch(job._id, isTest ? { indexerTest: result.test } : { indexerOutcome: result.outcome });
}

type Removal = Extract<JobPayload, { class: 'maintenance'; action: 'removeDownload' }>;

type SubmitPayload = Extract<JobPayload, { class: 'download.submit' }>;

async function removeWhatTheSubmitMayHaveAdded(ctx: MutationCtx, submit: SubmitPayload, clientRef: string | undefined): Promise<void> {
  const clientKind = clientKindOf(submit.source);
  const grab = await ctx.db.get(submit.grabId);
  await enqueueJob(ctx, {
    payload: {
      class: 'maintenance',
      action: 'removeDownload',
      downloadId: submit.downloadId,
      clientKind,
      ...(clientRef !== undefined ? { clientRef } : {}),
      ...(submit.releaseTitle ? { releaseTitle: submit.releaseTitle } : {}),
      deleteData: true,
      ...(clientKind === 'qbittorrent' || clientRef === undefined ? { correlationTag: submit.correlationTag } : {}),
    },
    idempotencyKey: `removeDownload:${submit.downloadId}`,
    ...(grab ? { grabId: grab._id } : {}),
  });
}

async function removeWhatACancelledGrabsSubmitMayHaveAdded(ctx: MutationCtx, job: Doc<'jobs'>): Promise<void> {
  const reachedAWorker = job.leaseEpoch > 0;
  if (job.payload?.class !== 'download.submit' || !reachedAWorker) return;
  const grab = await ctx.db.get(job.payload.grabId);
  const cancelledOrDeleted = !grab || grab.cancelRequested;
  if (cancelledOrDeleted) await removeWhatTheSubmitMayHaveAdded(ctx, job.payload, undefined);
}

async function workOfCandidate(ctx: MutationCtx, candidate: Doc<'candidates'> | null): Promise<Doc<'works'> | null> {
  const attempt = candidate && (await ctx.db.get(candidate.searchAttemptId));
  return attempt && (await ctx.db.get(attempt.workId));
}

async function raiseItemLeftInClient(ctx: MutationCtx, removal: Removal, why: string | undefined): Promise<void> {
  const download = removal.downloadId ? await ctx.db.get(removal.downloadId) : null;
  const grab = download && (await ctx.db.get(download.grabId));
  const candidate = grab && (await ctx.db.get(grab.candidateId));
  const keptForADeletedWorksSweep = grab !== null && !(await workOfCandidate(ctx, candidate));
  if (keptForADeletedWorksSweep) return;
  const torrent = removal.clientKind === 'qbittorrent';
  const foundByTag = removal.clientRef === undefined;
  const item: ItemLeftInClient = {
    clientKind: removal.clientKind,
    ...(removal.clientRef !== undefined ? { clientRef: removal.clientRef } : {}),
    ...((torrent || foundByTag) && removal.correlationTag ? { correlationTag: removal.correlationTag } : {}),
    name: removal.releaseTitle ?? candidate?.title ?? removal.clientRef ?? `tagged ${removal.correlationTag}`,
    ...(removal.downloadId ? { downloadId: removal.downloadId } : {}),
    deleteData: removal.deleteData,
  };
  const failure = why ? `the removal failed: ${why}` : 'the removal failed';
  const which = removal.clientRef ?? `tagged ${removal.correlationTag}`;
  await raiseIssue(ctx, { code: 'orphanClientItem', detail: `${item.clientKind} ${which}: ${item.name}: ${failure}`.slice(0, 2000), orphanItems: [item] });
}

/** A job that ended without success: its entity fails or is cancelled (`queue.fail`). */
export async function applyEnd(
  ctx: MutationCtx,
  job: Doc<'jobs'>,
  outcome: 'failed' | 'cancelled',
  failureCode?: FailureCode,
  /** This failure's detail: `lastError` is patched onto the job only after `applyEnd`. */
  detail?: string,
): Promise<void> {
  const payload = job.payload;
  const event = { kind: outcome === 'failed' ? 'stageFailed' : 'cancelled', ...(failureCode ? { failureCode } : {}) } as const;
  if (payload?.class === 'import') {
    const importJob = await ctx.db.get(payload.importJobId);
    if (importJob?.state === 'pending')
      await transition(ctx, 'importJob', importJob._id, outcome, {
        ...event,
        message: outcome === 'failed' ? 'The import failed.' : 'The import was cancelled.',
      });
  } else if (payload?.class === 'prepare') {
    await prepareEnded(ctx, job, outcome, failureCode, detail);
  } else if (payload?.class === 'rung') {
    await rungEnded(ctx, job, outcome, failureCode, detail);
  } else if (payload?.class === 'maintenance' && payload.action === 'scanLibrary') {
    const run = await ctx.db.get(payload.scanRunId);
    if (run?.state === 'reading') await ctx.db.patch(run._id, { state: outcome, finishedAt: Date.now() });
  } else if (payload?.class === 'download.submit') {
    await removeWhatACancelledGrabsSubmitMayHaveAdded(ctx, job);
  } else if (payload?.class === 'maintenance' && payload.action === 'removeDownload' && outcome === 'failed') {
    await raiseItemLeftInClient(ctx, payload, detail);
  } else if (payload?.class === 'maintenance' && payload.action === 'testUsenetServer') {
    await recordProviderTest(ctx, job._id, 'failed');
  } else if (payload?.class === 'watchImport' && payload.action === 'import') {
    await recordWatchImportEnded(ctx, job._id, detail);
  } else if (payload?.class === 'markers' && outcome === 'failed') {
    await markersEnded(ctx, job, []);
  }
}
