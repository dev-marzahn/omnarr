import type { Stats } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { compare, heightLabel, type JobResult, type ProbeSummary, RungPayload, type RungResult, rungSizeBytes, rungTarget } from '@omnarr/contracts';

import { inside, toLocal } from '../fs/layout.ts';
import { inodeOf, statIfExists } from '../fs/space.ts';
import { rungArgs } from '../media/ffmpegArgs.ts';
import { refuseDolbyVisionWithoutFallback } from '../media/prepare.ts';
import { checkRung, rungMismatch } from '../media/rungCheck.ts';
import { type JobHandler, JobFailure } from '../runtime/lease.ts';
import { type EncodeDeps, inStaging } from './staging.ts';

export const RUNG_STEP = {
  checkingSource: 'Checking the file',
  checkingOutput: 'Checking the new file',
  moving: 'Moving into the ladder',
} as const;

export const encodingDetail = (height: number) => `Making the ${heightLabel(height)} version`;

const madeAfter = (rung: Stats, source: Stats) => rung.mtimeMs >= source.ctimeMs;

export function rungHandler(deps: EncodeDeps): JobHandler {
  return async (job, context): Promise<JobResult> => {
    const { signal, progress } = context;
    const payload = RungPayload.parse(job.payload);
    const { layout } = deps;
    const { height } = payload;
    const source = toLocal(layout, payload.sourcePath);
    const outputPath = toLocal(layout, payload.outputPath);
    if (!inside(layout.ladder, outputPath)) throw new JobFailure('pipelineError', 'A Rung is written only under ladder/.');
    const rung = `The ${heightLabel(height)} Rung`;

    const resultAt = async (rungProbe: ProbeSummary): Promise<RungResult> => {
      const info = await stat(outputPath);
      return { class: 'rung', outputPath: payload.outputPath, sizeBytes: info.size, inode: inodeOf(info), probe: rungProbe };
    };
    const madeFromThisSourceEarlier = async (sourceInfo: Stats, sourceProbe: ProbeSummary): Promise<ProbeSummary | undefined> => {
      const found = await statIfExists(outputPath);
      if (!found || !madeAfter(found, sourceInfo)) return undefined;
      const rungProbe = await deps.probe(outputPath, signal).catch((error: unknown) => (signal.aborted ? Promise.reject(error) : undefined));
      return rungProbe && !rungMismatch(sourceProbe, rungProbe, height) ? rungProbe : undefined;
    };

    return await inStaging(deps, job, context, rung, async (staging) => {
      progress(0, RUNG_STEP.checkingSource);
      const sourceInfo = await statIfExists(source);
      if (!sourceInfo || inodeOf(sourceInfo) !== payload.sourceInode) throw new JobFailure('pipelineError', `Source file missing: ${basename(source)}.`);
      const sourceProbe = await deps.probe(source, signal);
      const earlier = await madeFromThisSourceEarlier(sourceInfo, sourceProbe);
      if (earlier) return await resultAt(earlier);
      refuseDolbyVisionWithoutFallback(compare(sourceProbe, rungTarget(height)));

      await staging.makeRoom(sourceProbe.durationMs === undefined ? sourceInfo.size : rungSizeBytes(height, sourceProbe.durationMs));
      const encoded = join(staging.folder, 'rung.mp4');
      await staging.encode(rungArgs(source, sourceProbe, height, encoded), encodingDetail(height), sourceProbe.durationMs);

      progress(0, RUNG_STEP.checkingOutput);
      const rungProbe = await deps.probe(encoded, signal);
      checkRung(sourceProbe, rungProbe, height);

      progress(0, RUNG_STEP.moving);
      await mkdir(dirname(outputPath), { recursive: true });
      await rename(encoded, outputPath);
      return await resultAt(rungProbe);
    });
  };
}
