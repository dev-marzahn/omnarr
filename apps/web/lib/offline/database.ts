import type { OfflineWatchEntry } from '@omnarr/contracts';

import type { OfflineKey, OfflineRecord } from './record';

const NAME = 'omnarr-offline';
const VERSION = 2;
const DOWNLOADS = 'downloads';
const EXTRAS = 'extras';
const WAITING_WATCH = 'waitingWatch';
const KEY_PATH = ['viewerId', 'unitId'];

export type WaitingWatch = OfflineKey & { entries: OfflineWatchEntry[] };

export type Stores = { downloads: IDBObjectStore; extras: IDBObjectStore; waitingWatch: IDBObjectStore };

export type OfflineDatabase = {
  reading: <T>(work: (stores: Stores) => Promise<T>) => Promise<T>;
  changing: <T>(work: (stores: Stores) => Promise<T>) => Promise<T>;
  onChange: (listener: () => void) => () => void;
};

export const idOf = ({ viewerId, unitId }: OfflineKey): [string, string] => [viewerId, unitId];

export const allOf = (viewerId: string): IDBKeyRange => IDBKeyRange.bound([viewerId], [viewerId, []]);

export const answerOf = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export const recordIn = ({ downloads }: Stores, key: OfflineKey): Promise<OfflineRecord | undefined> => answerOf(downloads.get(idOf(key)));

const committed = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });

function openDatabase(onLost: () => void): Promise<IDBDatabase> {
  const request = indexedDB.open(NAME, VERSION);
  request.onupgradeneeded = ({ oldVersion }) => {
    if (oldVersion < 1) {
      request.result.createObjectStore(DOWNLOADS, { keyPath: KEY_PATH });
      request.result.createObjectStore(EXTRAS);
    }
    if (oldVersion < 2) request.result.createObjectStore(WAITING_WATCH, { keyPath: KEY_PATH });
  };
  return answerOf(request).then((database) => {
    database.onclose = onLost;
    database.onversionchange = () => {
      database.close();
      onLost();
    };
    return database;
  });
}

export function offlineDatabase(): OfflineDatabase {
  let opened: Promise<IDBDatabase> | undefined;
  let channel: BroadcastChannel | undefined;
  const listeners = new Set<() => void>();
  const tellListeners = () => {
    for (const listener of listeners) listener();
  };
  function otherContexts(): BroadcastChannel {
    if (!channel) {
      channel = new BroadcastChannel(NAME);
      channel.onmessage = tellListeners;
    }
    return channel;
  }

  const forget = () => {
    opened = undefined;
  };

  async function inTransaction<T>(mode: IDBTransactionMode, work: (stores: Stores) => Promise<T>): Promise<T> {
    opened ??= openDatabase(forget);
    const database = await opened.catch((error: unknown) => {
      forget();
      throw error;
    });
    const transaction = database.transaction([DOWNLOADS, EXTRAS, WAITING_WATCH], mode);
    const [result] = await Promise.all([
      work({
        downloads: transaction.objectStore(DOWNLOADS),
        extras: transaction.objectStore(EXTRAS),
        waitingWatch: transaction.objectStore(WAITING_WATCH),
      }),
      committed(transaction),
    ]);
    return result;
  }

  return {
    reading: (work) => inTransaction('readonly', work),
    async changing(work) {
      const result = await inTransaction('readwrite', work);
      otherContexts().postMessage(null);
      tellListeners();
      return result;
    },
    onChange(listener) {
      otherContexts();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
