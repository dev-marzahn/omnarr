import type { WorkerAnswer, WorkerRequest, WorkerResult } from './offline.worker';
import type { OfflineSupport } from './support';
import type { TransferJob, TransferOutcome } from './transfer';

function askWorker(request: WorkerRequest, signal?: AbortSignal): Promise<WorkerResult> {
  const worker = new Worker(new URL('./offline.worker.ts', import.meta.url), { type: 'module' });
  const send = (message: WorkerRequest) => worker.postMessage(message);
  const stop = () => send({ name: 'stop' });
  return new Promise<WorkerResult>((resolve, reject) => {
    const crashed = () => reject(new Error('The offline worker crashed'));
    worker.onmessage = ({ data }: MessageEvent<WorkerAnswer>) => (data.name === 'crashed' ? crashed() : resolve(data));
    worker.onerror = crashed;
    send(request);
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
  }).finally(() => {
    signal?.removeEventListener('abort', stop);
    worker.terminate();
  });
}

export async function transferInWorker(job: TransferJob, signal: AbortSignal): Promise<TransferOutcome> {
  const answer = await askWorker({ name: 'transfer', job }, signal);
  return answer.name === 'transferred' ? answer.outcome : { name: 'failed' };
}

const APIS_NEEDED = ['locks', 'storage'] as const;

export async function browserSupport(): Promise<OfflineSupport> {
  if (!isSecureContext) return 'needsHttps';
  if (!APIS_NEEDED.every((api) => api in navigator) || typeof BroadcastChannel === 'undefined') return 'noStorage';
  const answer = await askWorker({ name: 'probe' });
  return answer.name === 'probed' && answer.storesVideos ? 'supported' : 'noStorage';
}

const ONE_TAB_DOWNLOADS = 'omnarr-offline';

export function whileInFront(task: (signal: AbortSignal) => Promise<void>): () => void {
  let front: AbortController | undefined;
  const leave = () => {
    front?.abort();
    front = undefined;
  };
  const follow = () => {
    leave();
    if (document.visibilityState !== 'visible') return;
    const { signal } = (front = new AbortController());
    navigator.locks.request(ONE_TAB_DOWNLOADS, { signal }, () => task(signal)).catch(() => undefined);
  };
  document.addEventListener('visibilitychange', follow);
  follow();
  return () => {
    document.removeEventListener('visibilitychange', follow);
    leave();
  };
}

export async function keepScreenOn(): Promise<() => void> {
  const lock = 'wakeLock' in navigator ? await navigator.wakeLock.request('screen').catch(() => undefined) : undefined;
  return () => void lock?.release();
}
