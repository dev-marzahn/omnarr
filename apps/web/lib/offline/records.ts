import { answerOf, idOf, offlineDatabase, type OfflineDatabase, recordIn } from './database';
import { type OfflineExtras, type OfflineKey, type OfflineRecord, withExtrasStored } from './record';

export interface OfflineRecords {
  all(): Promise<OfflineRecord[]>;
  get(key: OfflineKey): Promise<OfflineRecord | undefined>;
  add(record: OfflineRecord): Promise<void>;
  update(key: OfflineKey, change: (record: OfflineRecord) => OfflineRecord): Promise<OfflineRecord | undefined>;
  remove(key: OfflineKey): Promise<void>;
  extrasOf(key: OfflineKey): Promise<OfflineExtras | undefined>;
  keepExtras(key: OfflineKey, fileId: string, extras: OfflineExtras): Promise<void>;
  onChange: OfflineDatabase['onChange'];
}

export function browserRecords({ reading, changing, onChange } = offlineDatabase()): OfflineRecords {
  return {
    all: () => reading(({ downloads }) => answerOf<OfflineRecord[]>(downloads.getAll())),
    get: (key) => reading((stores) => recordIn(stores, key)),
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
    extrasOf: (key) => reading(({ extras }) => answerOf<OfflineExtras | undefined>(extras.get(idOf(key)))),
    keepExtras: (key, fileId, extras) =>
      changing(async (stores) => {
        const record = await recordIn(stores, key);
        if (record?.file.fileId !== fileId) return;
        await Promise.all([answerOf(stores.extras.put(extras, idOf(key))), answerOf(stores.downloads.put(withExtrasStored(record)))]);
      }),
    onChange,
  };
}
