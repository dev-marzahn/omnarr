import { api } from '@omnarr/backend/api';
import { ConvexClient } from 'convex/browser';

import { isPlayable } from '../viewerStates';
import type { ConnectAs } from './watchSync';

function viewerOf(token: string): string {
  const claims = token.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/');
  return (JSON.parse(atob(claims)) as { sub: string }).sub;
}

export async function tokenOf(viewerId: string, sessionToken: () => Promise<string | undefined>): Promise<string | null> {
  const token = await sessionToken().catch(() => undefined);
  return token !== undefined && viewerOf(token) === viewerId ? token : null;
}

export const watchConnections =
  (convexUrl: string, sessionToken: () => Promise<string | undefined>): ConnectAs =>
  (viewerId) => {
    const client = new ConvexClient(convexUrl, { unsavedChangesWarning: false });
    client.setAuth(() => tokenOf(viewerId, sessionToken));
    return {
      send: (entries) => client.mutation(api.api.player.saveOfflineWatch, { entries }),
      saveAsNow: ({ at: _at, ...change }) =>
        'watched' in change ? client.mutation(api.api.player.setWatched, change) : client.mutation(api.api.player.savePosition, change),
      follow: (unitId, onWatch, onRefused) =>
        client.onUpdate(api.api.player.unit, { unitId }, (unit) => onWatch(unit && isPlayable(unit.state) ? unit.watch : undefined), onRefused),
      close: () => void client.close(),
    };
  };
