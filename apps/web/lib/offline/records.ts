import { type OfflineExtras, type OfflineKey, type OfflineRecord, withExtrasStored } from './record';

export interface OfflineRecords {
  all(): Promise<OfflineRecord[]>;
  get(key: OfflineKey): Promise<OfflineRecord | undefined>;
  add(record: OfflineRecord): Promise<void>;
  update(key: OfflineKey, change: (record: OfflineRecord) => OfflineRecord): Promise<OfflineRecord | undefined>;
  remove(key: OfflineKey): Promise<void>;
  extrasOf(key: OfflineKey): Promise<OfflineExtras | undefined>;
  keepExtras(key: OfflineKey, fileId: string, extras: OfflineExtras): Promise<void>;
  onChange(listener: () => void): () => void;
}

const NAME = 'omnarr-offline';
const VERSION = 1;
const DOWNLOADS = 'downloads';
const EXTRAS = 'extras';

const idOf = ({ viewerId, unitId }: OfflineKey): [string, string] => [viewerId, unitId];

const answerOf = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const committed = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });

function openDatabase(onLost: () => void): Promise<IDBDatabase> {
  const request = indexedDB.open(NAME, VERSION);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(DOWNLOADS, { keyPath: ['viewerId', 'unitId'] });
    request.result.createObjectStore(EXTRAS);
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

type Stores = { downloads: IDBObjectStore; extras: IDBObjectStore };

const recordIn = ({ downloads }: Stores, key: OfflineKey): Promise<OfflineRecord | undefined> => answerOf(downloads.get(idOf(key)));

export function browserRecords(): OfflineRecords {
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
    const transaction = database.transaction([DOWNLOADS, EXTRAS], mode);
    const [result] = await Promise.all([
      work({ downloads: transaction.objectStore(DOWNLOADS), extras: transaction.objectStore(EXTRAS) }),
      committed(transaction),
    ]);
    return result;
  }

  async function changing<T>(work: (stores: Stores) => Promise<T>): Promise<T> {
    const result = await inTransaction('readwrite', work);
    otherContexts().postMessage(null);
    tellListeners();
    return result;
  }

  return {
    all: () => inTransaction('readonly', ({ downloads }) => answerOf<OfflineRecord[]>(downloads.getAll())),
    get: (key) => inTransaction('readonly', (stores) => recordIn(stores, key)),
    add: (record) =>
      changing(async (stores) => {
        if (!(await recordIn(stores, record))) await answerOf(stores.downloads.put(record));
      }),
    update: (key, change) =>
      changing(async (stores) => {
        const record = await recordIn(stores, key);
        if (!record) return undefined;
        const changed = change(record);
        await answerOf(stores.downloads.put(changed));
        return changed;
      }),
    remove: (key) =>
      changing(async ({ downloads, extras }) => {
        await Promise.all([answerOf(downloads.delete(idOf(key))), answerOf(extras.delete(idOf(key)))]);
      }),
    extrasOf: (key) => inTransaction('readonly', ({ extras }) => answerOf<OfflineExtras | undefined>(extras.get(idOf(key)))),
    keepExtras: (key, fileId, extras) =>
      changing(async (stores) => {
        const record = await recordIn(stores, key);
        if (record?.file.fileId !== fileId) return;
        await Promise.all([answerOf(stores.extras.put(extras, idOf(key))), answerOf(stores.downloads.put(withExtrasStored(record)))]);
      }),
    onChange(listener) {
      otherContexts();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
