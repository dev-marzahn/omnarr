import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { DEFAULT_LIMITS, type LeasedJob, type ProbeSummary } from '@omnarr/contracts';
import type { GenericId } from 'convex/values';

import type { WorkerBackend } from '../convex.ts';
import { errorFailureCode } from '../failures.ts';
import { type DataLayout, stagingPath } from '../fs/layout.ts';
import { freeBytesAt } from '../fs/space.ts';
import type { RunOptions } from '../media/prepare.ts';
import { type JobContext, JobFailure } from '../runtime/lease.ts';

export type EncodeDeps = {
  layout: DataLayout;
  probe: (path: string, signal: AbortSignal) => Promise<ProbeSummary>;
  run: (options: RunOptions) => Promise<void>;
  backend: Pick<WorkerBackend, 'artifactUploadUrl'>;
  fetch?: typeof fetch;
  freeBytes?: (path: string) => Promise<number>;
};

export type Staging = {
  folder: string;
  logPath: string;
  makeRoom: (estimatedBytes: number) => Promise<void>;
  encode: (args: string[], detail: string, durationMs?: number) => Promise<void>;
};

export async function inStaging<T>(
  deps: EncodeDeps,
  job: LeasedJob,
  { signal, progress }: JobContext,
  work: string,
  steps: (staging: Staging) => Promise<T>,
): Promise<T> {
  const folder = stagingPath(deps.layout, job.jobId);
  const logPath = join(folder, 'ffmpeg.log');
  const staging: Staging = {
    folder,
    logPath,
    makeRoom: async (estimatedBytes) => {
      const needed = estimatedBytes + DEFAULT_LIMITS.freeSpaceMarginBytes;
      const free = await (deps.freeBytes ?? freeBytesAt)(deps.layout.staging);
      if (free < needed) throw new JobFailure('diskFull', `${work} needs ${needed} bytes in staging/ (with the margin); ${free} bytes free.`);
      await mkdir(folder, { recursive: true });
    },
    encode: async (args, detail, durationMs) => {
      progress(0, detail);
      await deps.run({
        command: 'ffmpeg',
        args,
        signal,
        logPath,
        nice: true,
        ...(durationMs === undefined ? {} : { durationMs }),
        onProgress: (fraction) => progress(fraction, detail),
      });
    },
  };
  try {
    return await steps(staging);
  } catch (error) {
    if (signal.aborted) throw error;
    return await rethrowWithLog(deps, job, logPath, error, work);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function rethrowWithLog(deps: EncodeDeps, job: LeasedJob, logPath: string, error: unknown, work: string): Promise<never> {
  const failure =
    error instanceof JobFailure
      ? error
      : errorFailureCode(error) === 'diskFull'
        ? new JobFailure('diskFull', `${work} ran out of disk space.`, undefined, { cause: error })
        : undefined;
  if (!failure) throw error;
  const storageId = await uploadLog(deps, job, logPath).catch(() => undefined);
  if (storageId) failure.artifactStorageId = storageId;
  throw failure;
}

async function uploadLog(deps: EncodeDeps, job: LeasedJob, logPath: string): Promise<GenericId<'_storage'> | undefined> {
  const body = await readFile(logPath).catch(() => undefined);
  if (!body?.length) return undefined;
  const { uploadUrl } = await deps.backend.artifactUploadUrl({ jobId: job.jobId, leaseEpoch: job.leaseEpoch });
  const response = await (deps.fetch ?? fetch)(uploadUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body });
  if (!response.ok) return undefined;
  return ((await response.json()) as { storageId?: GenericId<'_storage'> }).storageId;
}
