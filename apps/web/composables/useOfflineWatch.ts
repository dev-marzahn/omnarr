import { api } from '@omnarr/backend/api';
import type { UnitWatch } from '@omnarr/contracts';

import { offlineDatabase } from '~/lib/offline/database';
import { forgetDeletedViewers } from '~/lib/offline/deletedViewers';
import { browserFiles } from '~/lib/offline/files';
import type { UnitId } from '~/lib/offline/record';
import { waitingNow, watchKeeper, watchRecords } from '~/lib/offline/watch';
import { watchConnections } from '~/lib/offline/watchConnection';
import { syncWatch } from '~/lib/offline/watchSync';
import { whileReached } from '~/lib/offline/whileReached';

function createOfflineWatch() {
  const { $auth } = useNuxtApp();
  const { viewerId, downloadOf } = useOffline();
  const isReached = useServerReach();
  const deletedAccounts = useQueryOnce(api.api.player.deletedAccounts);
  const database = offlineDatabase();
  const records = watchRecords(database);
  const connectAs = watchConnections(useUrls().convex, async () => (await $auth.convex.token({ fetchOptions: { throw: false } })).data?.token);
  const waiting = waitingNow(viewerId, records);

  whileReached(
    isReached,
    viewerId,
    () => forgetDeletedViewers(database, browserFiles, (viewerIds) => deletedAccounts({ viewerIds })),
    (viewer, signal) => syncWatch(viewer, records, connectAs, signal),
  );

  return {
    keeperForWhoIsSignedIn: () => watchKeeper(() => viewerId.value, records, waiting),
    withWaitingMark: waiting.withMark,
    watchOf: (unitId: UnitId): UnitWatch | undefined => downloadOf(unitId)?.watch,
  };
}

type OfflineWatch = ReturnType<typeof createOfflineWatch>;
let offlineWatch: OfflineWatch | undefined;

export function useOfflineWatch(): OfflineWatch {
  return (offlineWatch ??= effectScope(true).run(createOfflineWatch)!);
}
