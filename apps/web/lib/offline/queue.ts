import { type AttemptDevice, type AttemptOutcome, attemptWith } from './attempt';
import { type Connection, connectionFor, type Running } from './connection';
import type { OfflineFiles } from './files';
import type { AskLinks } from './links';
import { fileNameOf, isWaiting, type OfflineKey, type OfflineRecord, startOverWith, type StopReason, withCommitted } from './record';
import { pause, runWithin } from './timing';

export type QueueDevice = AttemptDevice & {
  files: OfflineFiles;
  network: EventTarget;
  keepScreenOn: () => Promise<() => void>;
};

const SERVER_RETRIES_MS = [0, 5_000, 10_000, 20_000, 40_000, 80_000];
const NETWORK_RETRIES_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const AFTER_ERROR_MS = 5_000;

const DISCARDS: Record<StopReason, boolean> = {
  noSpaceToStart: true,
  ranOutOfSpace: true,
  cantPlay: true,
  gone: true,
  notSetUp: false,
  failed: false,
};

const networkRetryMs = (cuts: number): number => NETWORK_RETRIES_MS[Math.min(cuts, NETWORK_RETRIES_MS.length - 1)]!;

export function downloadQueue(
  viewerId: string,
  device: QueueDevice,
  askLinks: AskLinks,
  onRunning: (running: Running | undefined) => void,
): (signal: AbortSignal) => Promise<void> {
  const { records, files, network } = device;
  const attempt = attemptWith(device, askLinks);

  async function stopWith(record: OfflineRecord, reason: StopReason): Promise<void> {
    if (DISCARDS[reason]) await files.remove(fileNameOf(record));
    await records.update(record, (current) => ({ ...(DISCARDS[reason] ? withCommitted(current, 0) : current), stopped: reason }));
  }

  async function settle(
    record: OfflineRecord,
    outcome: AttemptOutcome,
    retries: { failures: number; cuts: number },
    connection: Connection,
    signal: AbortSignal,
  ): Promise<'again' | 'done'> {
    switch (outcome.name) {
      case 'stored':
      case 'stopped':
      case 'removed':
        return 'done';
      case 'replaced':
        await records.update(record, (current) => startOverWith(current, outcome.copy));
        await files.remove(fileNameOf(record));
        return 'again';
      case 'refused':
      case 'noSpace':
        await stopWith(record, outcome.reason);
        return 'done';
      case 'noConnection':
        connection.lostAt(record.file.committedBytes);
        await pause(networkRetryMs(retries.cuts++), signal, { target: network, event: 'online' });
        return 'again';
      case 'expired':
      case 'missing':
      case 'failed': {
        const wait = SERVER_RETRIES_MS[retries.failures++];
        if (wait === undefined) {
          await stopWith(record, 'failed');
          return 'done';
        }
        await pause(wait, signal);
        return 'again';
      }
    }
  }

  async function download(key: OfflineKey, connection: Connection, signal: AbortSignal): Promise<void> {
    let retries = { failures: 0, cuts: 0 };
    let record = await records.get(key);
    while (record && isWaiting(record) && !signal.aborted) {
      const outcome = await attempt(record, connection.answered, signal);
      const reached: OfflineRecord | undefined = await records.get(key);
      if (!reached || signal.aborted) return;
      if (reached.file.committedBytes > record.file.committedBytes) retries = { failures: 0, cuts: 0 };
      if ((await settle(reached, outcome, retries, connection, signal)) === 'done') return;
      record = await records.get(key);
    }
  }

  async function sweep(): Promise<OfflineRecord[]> {
    const names = await files.names();
    const all = await records.all();
    const wanted = new Set(all.map(fileNameOf));
    await Promise.allSettled(names.filter((name) => !wanted.has(name)).map((name) => files.remove(name)));
    return all;
  }

  function nextChange(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        stopListening();
        signal.removeEventListener('abort', done);
        resolve();
      };
      const stopListening = records.onChange(done);
      signal.addEventListener('abort', done);
      if (signal.aborted) done();
    });
  }

  async function downloadUnlessRemoved(record: OfflineRecord, signal: AbortSignal): Promise<void> {
    const run = runWithin(signal);
    const connection = connectionFor(record, device.keepScreenOn, onRunning);
    const follow = async () => {
      const current = await records.get(record);
      if (run.signal.aborted) return;
      if (current) connection.reached(current.file.committedBytes);
      else run.abort();
    };
    const stopListening = records.onChange(() => void follow().catch(() => undefined));
    try {
      await download(record, connection, run.signal);
    } finally {
      stopListening();
      run.abort();
      run.end();
      connection.end();
    }
  }

  async function step(signal: AbortSignal): Promise<void> {
    const changed = nextChange(signal);
    const [next] = (await sweep()).filter((record) => record.viewerId === viewerId && isWaiting(record)).sort((a, b) => a.addedAt - b.addedAt);
    if (next) await downloadUnlessRemoved(next, signal);
    else await changed;
  }

  return async (signal) => {
    while (!signal.aborted) await step(signal).catch(() => pause(AFTER_ERROR_MS, signal));
  };
}
