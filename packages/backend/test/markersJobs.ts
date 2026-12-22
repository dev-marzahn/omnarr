import type { FailureCode, LeasedJob, Markers, MarkersPayload } from '@omnarr/contracts';

import { api } from '../convex/_generated/api';
import type { Doc, Id } from '../convex/_generated/dataModel';
import { worker, type Backend } from './setup';

export const markersJobRows = async (t: Backend): Promise<Doc<'jobs'>[]> =>
  (await t.run((ctx) => ctx.db.query('jobs').collect())).filter((job) => job.class === 'markers');

export async function waitingMarkersPayloads(t: Backend): Promise<MarkersPayload[]> {
  const waiting = (await markersJobRows(t)).filter((job) => job.status === 'queued' || job.status === 'waiting');
  return waiting.flatMap(({ payload }) => (payload?.class === 'markers' ? [payload] : []));
}

export function markersWorker(t: Backend, sessionId: Id<'workerSessions'>) {
  const leaseOf = ({ jobId, leaseEpoch }: LeasedJob) => ({ ...worker, jobId, leaseEpoch });
  return {
    async claim(): Promise<LeasedJob & { payload: MarkersPayload }> {
      const [job] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'markers', max: 1 });
      if (job?.payload.class !== 'markers') throw new Error('no markers job queued');
      return { ...job, payload: job.payload };
    },
    report: (job: LeasedJob, found: [Id<'files'>, Markers][]) =>
      t.mutation(api.jobs.queue.complete, {
        ...leaseOf(job),
        result: { class: 'markers', files: found.map(([fileId, markers]) => ({ fileId, markers })) },
      }),
    fail: (job: LeasedJob, failureCode: FailureCode | 'cancelled') =>
      t.mutation(api.jobs.queue.fail, { ...leaseOf(job), failureCode, detail: 'ffmpeg exited with code 1' }),
    release: (job: LeasedJob) => t.mutation(api.jobs.queue.release, leaseOf(job)),
  };
}
