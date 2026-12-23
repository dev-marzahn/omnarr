import {
  markedAs,
  type OfflineMark,
  type OfflineWatchEntry,
  type SavePositionRequest,
  type SetWatchedRequest,
  stoppedAt,
  type UnitWatch,
  unitWatch,
  UNKNOWN_TIMELINE,
  type WatchTimeline,
} from '@omnarr/contracts';
import { type Ref, shallowRef, watch } from 'vue';

import { answerOf, allOf, idOf, type OfflineDatabase, recordIn, type Stores, type WaitingWatch } from './database';
import type { OfflineKey, OfflineRecord, UnitId } from './record';
import { unlessSilent } from './timing';

export type WatchChange = Pick<SavePositionRequest, 'seconds'> | Pick<SetWatchedRequest, 'watched'>;

export type WatchWork = { entries: OfflineWatchEntry[]; copies: UnitId[] };

export type WatchRecords = Pick<OfflineDatabase, 'onChange'> & {
  keep(key: OfflineKey, change: WatchChange, timeline: WatchTimeline): Promise<void>;
  keepFromServer(key: OfflineKey, watch: UnitWatch): Promise<void>;
  workFor(viewerId: string): Promise<WatchWork>;
  settle(viewerId: string, sent: readonly OfflineWatchEntry[]): Promise<void>;
};

const isMark = (entry: OfflineWatchEntry): entry is OfflineMark => 'watched' in entry;

function entryOf(unitId: UnitId, change: WatchChange, timeline: WatchTimeline, at: number): OfflineWatchEntry {
  if ('watched' in change) return { unitId, watched: change.watched, at };
  const { seconds } = change;
  return stoppedAt(seconds, false, timeline).watched ? { unitId, watched: true, at } : { unitId, seconds, at };
}

const withEntry = (waiting: readonly OfflineWatchEntry[], entry: OfflineWatchEntry): OfflineWatchEntry[] =>
  isMark(entry) ? [entry] : [...waiting.filter(isMark), entry];

const watchAfter = (entry: OfflineWatchEntry, before: UnitWatch | undefined, timeline: WatchTimeline): UnitWatch =>
  unitWatch(isMark(entry) ? markedAs(entry.watched) : stoppedAt(entry.seconds, before?.watched ?? false, timeline), timeline);

const waitingIn = ({ waitingWatch }: Stores, key: OfflineKey): Promise<WaitingWatch | undefined> => answerOf(waitingWatch.get(idOf(key)));

async function outdatedCopy(stores: Stores, key: OfflineKey, { watched, resumeSeconds }: UnitWatch): Promise<OfflineRecord | undefined> {
  const [waiting, record] = await Promise.all([waitingIn(stores, key), recordIn(stores, key)]);
  const isCurrent = record?.watch?.watched === watched && record.watch.resumeSeconds === resumeSeconds;
  return waiting || isCurrent ? undefined : record;
}

export const watchRecords = ({ reading, changing, onChange }: OfflineDatabase): WatchRecords => ({
  onChange,
  keep(key, change, timeline) {
    const madeAt = Date.now();
    return changing(async (stores) => {
      const [waiting, record] = await Promise.all([waitingIn(stores, key), recordIn(stores, key)]);
      const entries = waiting?.entries ?? [];
      const entry = entryOf(key.unitId, change, timeline, Math.max(madeAt, (entries.at(-1)?.at ?? 0) + 1));
      await answerOf(stores.waitingWatch.put({ ...key, entries: withEntry(entries, entry) } satisfies WaitingWatch));
      if (record) await answerOf(stores.downloads.put({ ...record, watch: watchAfter(entry, record.watch, timeline) } satisfies OfflineRecord));
    });
  },
  async keepFromServer(key, watch) {
    if (!(await reading((stores) => outdatedCopy(stores, key, watch)))) return;
    await changing(async (stores) => {
      const record = await outdatedCopy(stores, key, watch);
      if (record) await answerOf(stores.downloads.put({ ...record, watch } satisfies OfflineRecord));
    });
  },
  workFor: (viewerId) =>
    reading(async ({ waitingWatch, downloads }) => {
      const [waiting, copies] = await Promise.all([
        answerOf<WaitingWatch[]>(waitingWatch.getAll(allOf(viewerId))),
        answerOf<OfflineRecord[]>(downloads.getAll(allOf(viewerId))),
      ]);
      return {
        entries: waiting.flatMap(({ entries }) => entries).sort((a, b) => a.at - b.at),
        copies: copies.map(({ unitId }) => unitId),
      };
    }),
  settle: (viewerId, sent) =>
    changing(async (stores) => {
      for (const { unitId, at } of sent) {
        const key = { viewerId, unitId };
        const waiting = await waitingIn(stores, key);
        const entries = waiting?.entries.filter((entry) => entry.at !== at) ?? [];
        if (entries.length > 0) await answerOf(stores.waitingWatch.put({ ...key, entries } satisfies WaitingWatch));
        else await answerOf(stores.waitingWatch.delete(idOf(key)));
      }
    }),
});

export type KeepWatch = (unitId: UnitId, change: WatchChange, timeline: WatchTimeline, saveOnServer: () => Promise<unknown>) => Promise<void>;

type WatchedUnit = { unitId: UnitId; watch: UnitWatch };

export type WaitingNow = { withMark: <Unit extends WatchedUnit>(unit: Unit) => Unit; isNoneFor: (unitId: UnitId) => boolean };

export function waitingNow(viewerId: Readonly<Ref<string | undefined>>, records: WatchRecords): WaitingNow {
  const waiting = shallowRef<readonly OfflineWatchEntry[]>();
  async function read(): Promise<void> {
    const viewer = viewerId.value;
    const entries = viewer === undefined ? [] : (await records.workFor(viewer)).entries;
    if (viewer === viewerId.value) waiting.value = entries;
  }
  const forget = () => {
    waiting.value = undefined;
  };
  const refresh = () => void read().catch(forget);
  watch(viewerId, forget, { flush: 'sync' });
  watch(viewerId, refresh, { immediate: true });
  records.onChange(refresh);
  return {
    withMark(unit) {
      const mark = waiting.value?.filter(isMark).find((entry) => entry.unitId === unit.unitId);
      return mark ? { ...unit, watch: unitWatch(markedAs(mark.watched), UNKNOWN_TIMELINE) } : unit;
    },
    isNoneFor: (unitId) => waiting.value?.every((entry) => entry.unitId !== unitId) ?? false,
  };
}

export type WatchKeeper = { keep: KeepWatch; serverHasAllOf: (unitId: UnitId) => boolean };

export function watchKeeper(signedIn: () => string | undefined, records: WatchRecords, waiting: WaitingNow): WatchKeeper {
  let viewer = signedIn();
  return {
    async keep(unitId, change, timeline, saveOnServer) {
      viewer ??= signedIn();
      if (viewer !== undefined) {
        const kept = records.keep({ viewerId: viewer, unitId }, change, timeline).then(
          () => true,
          () => false,
        );
        if ((await unlessSilent(kept, new AbortController().signal)) === true) return;
      }
      if (viewer === signedIn()) await saveOnServer();
    },
    serverHasAllOf: (unitId) => viewer === signedIn() && waiting.isNoneFor(unitId),
  };
}
