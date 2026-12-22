import { openForWriting, storesVideos } from './files';
import { browserRecords } from './records';
import { transfer, type TransferJob, type TransferOutcome } from './transfer';

export type WorkerRequest = { name: 'probe' } | { name: 'transfer'; job: TransferJob } | { name: 'stop' };
export type WorkerResult = { name: 'probed'; storesVideos: boolean } | { name: 'transferred'; outcome: TransferOutcome };
export type WorkerAnswer = WorkerResult | { name: 'crashed' };

const stopping = new AbortController();
const answer = (message: WorkerAnswer) => postMessage(message);

async function handle(request: WorkerRequest): Promise<void> {
  switch (request.name) {
    case 'probe':
      return answer({ name: 'probed', storesVideos: await storesVideos() });
    case 'transfer':
      return answer({ name: 'transferred', outcome: await transfer(request.job, { records: browserRecords(), open: openForWriting }, stopping.signal) });
    case 'stop':
      return stopping.abort();
  }
}

addEventListener('message', ({ data }: MessageEvent<WorkerRequest>) => void handle(data).catch(() => answer({ name: 'crashed' })));
