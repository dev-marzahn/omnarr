import { DELETED_ACCOUNTS_CAP } from '@omnarr/contracts';

import { allOf, answerOf, type OfflineDatabase } from './database';
import type { OfflineFiles } from './files';
import { viewerOfFile } from './record';

const viewersWithRows = ({ reading }: OfflineDatabase): Promise<string[]> =>
  reading(async (stores) => {
    const keys = await Promise.all(Object.values(stores).map((store) => answerOf(store.getAllKeys())));
    return (keys.flat() as [string, string][]).map(([viewerId]) => viewerId);
  });

const deleteRowsOf = (viewerId: string, { changing }: OfflineDatabase): Promise<unknown> =>
  changing((stores) => Promise.all(Object.values(stores).map((store) => answerOf(store.delete(allOf(viewerId))))));

export async function forgetDeletedViewers(
  database: OfflineDatabase,
  files: OfflineFiles,
  deletedAmong: (viewerIds: string[]) => Promise<string[]>,
): Promise<void> {
  const names = await files.names().catch(() => []);
  const viewerIds = [...new Set([...names.map(viewerOfFile), ...(await viewersWithRows(database))])];
  for (let from = 0; from < viewerIds.length; from += DELETED_ACCOUNTS_CAP) {
    for (const viewerId of await deletedAmong(viewerIds.slice(from, from + DELETED_ACCOUNTS_CAP))) {
      await deleteRowsOf(viewerId, database);
      await Promise.allSettled(names.filter((name) => viewerOfFile(name) === viewerId).map((name) => files.remove(name)));
    }
  }
}
