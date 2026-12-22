import { ConvexClient } from 'convex/browser';
import { expect, test, vi } from 'vite-plus/test';

import { createConvexConnection } from '../lib/convexConnection';

function offlineClient() {
  const client = new ConvexClient('https://omnarr.invalid', { disabled: true });
  return { client, setAuth: vi.spyOn(client, 'setAuth') };
}

test('a client that replaces a signed-in one is signed in with the same token fetcher', () => {
  const first = offlineClient();
  const replacement = offlineClient();
  const clients = [first.client, replacement.client];
  const connection = createConvexConnection(() => clients.shift()!);
  const fetchToken = async () => 'session-jwt';

  connection.setAuth(fetchToken);
  expect(replacement.setAuth).not.toHaveBeenCalled();
  connection.reconnect();

  expect(replacement.setAuth).toHaveBeenCalledExactlyOnceWith(fetchToken);
});
