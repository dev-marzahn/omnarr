import { WATCH_IMPORT_BATCH_SIZE, WatchImportPayload, type WatchImportBatchRequest, type WatchImportResult } from '@omnarr/contracts';

import type { JobHandler } from '../runtime/lease.ts';
import { inspectJellyfinDb, readJellyfinWatchItems } from './jellyfinDb.ts';

export type WatchImportDeps = {
  configDir: string;
  backend: {
    watchImportBatch(request: WatchImportBatchRequest): Promise<void>;
  };
  fileExists: (path: string) => boolean;
};

export function watchImportHandler(deps: WatchImportDeps): JobHandler {
  return async (job, ctx): Promise<WatchImportResult> => {
    const payload = WatchImportPayload.parse(job.payload);
    if (payload.action === 'inspect') {
      const outcome = inspectJellyfinDb(deps.configDir);
      return { class: 'watchImport', action: 'inspect', result: outcome };
    }

    const read = readJellyfinWatchItems(deps.configDir, payload.mapping, deps.fileExists);
    if (read.outcome === 'noData') {
      return { class: 'watchImport', action: 'import', result: { outcome: 'noData' } };
    }
    if (read.outcome === 'unreadable') {
      return { class: 'watchImport', action: 'import', result: { outcome: 'unreadable', reason: read.reason } };
    }

    const total = read.items.length;
    for (let start = 0; start < total; start += WATCH_IMPORT_BATCH_SIZE) {
      ctx.signal.throwIfAborted();
      const batch = read.items.slice(start, start + WATCH_IMPORT_BATCH_SIZE);
      const processed = Math.min(start + batch.length, total);
      await deps.backend.watchImportBatch({
        jobId: job.jobId,
        leaseEpoch: job.leaseEpoch,
        total,
        processed,
        items: batch,
      });
      ctx.progress(total > 0 ? processed / total : 1);
    }

    return { class: 'watchImport', action: 'import', result: { outcome: 'done', total } };
  };
}
