import { OFFLINE_WATCH_ENTRIES_CAP, type OfflineWatchEntry, type OfflineWatchOutcome, type UnitWatch } from '@omnarr/contracts';

import type { UnitId } from './record';
import { nextCall, pause, runWithin, unlessAborted } from './timing';
import type { WatchRecords } from './watch';

export type WatchConnection = {
  send: (entries: OfflineWatchEntry[]) => Promise<OfflineWatchOutcome[]>;
  saveAsNow: (entry: OfflineWatchEntry) => Promise<unknown>;
  follow: (unitId: UnitId, onWatch: (watch: UnitWatch | undefined) => void, onRefused: () => void) => () => void;
  close: () => void;
};

export type ConnectAs = (viewerId: string) => WatchConnection;

export const TRY_AGAIN_MS = 10_000;

function copiesFollowed(connection: WatchConnection, onWatch: (unitId: UnitId, watch: UnitWatch) => void, onRefused: () => void) {
  const latest = new Map<UnitId, UnitWatch>();
  const followed = new Map<UnitId, () => void>();

  function follow(unitId: UnitId): () => void {
    return connection.follow(
      unitId,
      (watch) => {
        if (watch) {
          latest.set(unitId, watch);
          onWatch(unitId, watch);
        } else latest.delete(unitId);
      },
      onRefused,
    );
  }

  return {
    latest,
    only(copies: readonly UnitId[]) {
      for (const unitId of copies) if (!followed.has(unitId)) followed.set(unitId, follow(unitId));
      for (const [unitId, unfollow] of followed) {
        if (copies.includes(unitId)) continue;
        unfollow();
        followed.delete(unitId);
        latest.delete(unitId);
      }
    },
  };
}

async function syncOver(connection: WatchConnection, viewerId: string, records: WatchRecords, reachedSince: number, parent: AbortSignal): Promise<void> {
  const { signal, abort, end } = runWithin(parent);
  const keepFromServer = (unitId: UnitId, watch: UnitWatch) => records.keepFromServer({ viewerId, unitId }, watch);
  const copies = copiesFollowed(connection, (unitId, watch) => void keepFromServer(unitId, watch).catch(abort), abort);

  async function send(entries: OfflineWatchEntry[]): Promise<void> {
    const outcomes = await unlessAborted(connection.send(entries), signal);
    const refusedByPhoneClock = entries.filter((entry, index) => outcomes[index] === 'keptServer' && entry.at >= reachedSince);
    await unlessAborted(Promise.all(refusedByPhoneClock.map(connection.saveAsNow)), signal);
    await records.settle(viewerId, entries);
    for (const { unitId } of entries) {
      const watch = copies.latest.get(unitId);
      if (watch) await keepFromServer(unitId, watch);
    }
  }

  try {
    while (!signal.aborted) {
      const changed = nextCall(records.onChange, signal);
      const work = await records.workFor(viewerId);
      copies.only(work.copies);
      if (work.entries.length > 0) await send(work.entries.slice(0, OFFLINE_WATCH_ENTRIES_CAP));
      else await changed;
    }
  } finally {
    abort();
    end();
    connection.close();
  }
}

async function untilWork(viewerId: string, records: WatchRecords, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const changed = nextCall(records.onChange, signal);
    const { entries, copies } = await records.workFor(viewerId);
    if (entries.length > 0 || copies.length > 0) return;
    await changed;
  }
}

export async function syncWatch(viewerId: string, records: WatchRecords, connectAs: ConnectAs, signal: AbortSignal): Promise<void> {
  const reachedSince = Date.now();
  while (!signal.aborted) {
    try {
      await untilWork(viewerId, records, signal);
      if (!signal.aborted) await syncOver(connectAs(viewerId), viewerId, records, reachedSince, signal);
    } catch (error) {
      if (!signal.aborted) console.warn('Sending what was watched failed, trying again', error);
    }
    await pause(TRY_AGAIN_MS, signal);
  }
}
