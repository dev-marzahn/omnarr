import type { FileCheckPageResponse, LeasedJob, LibraryRootState } from '@omnarr/contracts';

import { api } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { enqueueFileCheck } from '../convex/library/missingFiles';
import { worker, type Backend, type Libraries } from './setup';

const SERIES_LADDER = '/data/ladder/series';

export type FileCheckFindings = {
  missing?: string[];
  roots?: Partial<Record<'series' | 'movies', LibraryRootState>>;
  goneFolders?: string[];
  seriesLadder?: { state: LibraryRootState; goneFolders?: string[] };
  whileChecking?: () => Promise<unknown>;
};

export const fileCheckWorker =
  (t: Backend, sessionId: Id<'workerSessions'>, libraries: Libraries) =>
  async (findings: FileCheckFindings = {}): Promise<void> => {
    await t.run((ctx) => enqueueFileCheck(ctx));
    const claimed: LeasedJob[] = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'maintenance', max: 5 });
    const job = claimed.find((leased) => leased.payload.class === 'maintenance' && leased.payload.action === 'checkLibraryFiles');
    if (job?.payload.class !== 'maintenance' || job.payload.action !== 'checkLibraryFiles') throw new Error('no check job');
    const lease = { jobId: job.jobId, leaseEpoch: job.leaseEpoch };
    const states = [];
    for (const root of job.payload.roots) {
      const seriesLadder = root.path === SERIES_LADDER ? findings.seriesLadder : undefined;
      const state = seriesLadder?.state ?? findings.roots?.[root.libraryId === libraries.series ? 'series' : 'movies'] ?? 'available';
      const gone = seriesLadder ? seriesLadder.goneFolders : root.libraryId === libraries.series ? findings.goneFolders : undefined;
      states.push({
        libraryId: root.libraryId,
        state,
        ...(state === 'mostMissing' ? { checkedWhenMostMissing: 4, missingWhenMostMissing: 3 } : {}),
        ...(state === 'available' && gone ? { goneFolders: gone } : {}),
      });
      if (state !== 'available') continue;
      let cursor: string | null = null;
      for (;;) {
        const page: FileCheckPageResponse = await t.mutation(api.library.missingFiles.page, { ...worker, ...lease, root: root.path, cursor });
        const verdicts = page.files.map((row) => ({ ...row, verdict: findings.missing?.includes(row.path) ? ('missing' as const) : ('present' as const) }));
        if (verdicts.length) await t.mutation(api.library.missingFiles.report, { ...worker, ...lease, verdicts });
        if (page.done) break;
        cursor = page.cursor;
      }
    }
    await findings.whileChecking?.();
    await t.mutation(api.jobs.queue.complete, {
      ...worker,
      ...lease,
      result: { class: 'maintenance', action: 'checkLibraryFiles', checked: 0, missing: 0, roots: states },
    });
  };
