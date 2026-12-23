import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';
import { ConvexClient } from 'convex/browser';
import { afterEach, expect, test, vi } from 'vite-plus/test';

import { createConvexConnection } from '../lib/convexConnection';

afterEach(() => vi.unstubAllGlobals());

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

class SilentSocket extends EventTarget {
  public readyState = 0;
  public send() {}
  public close() {}
}

test('a mutation that must outlive the page leaves at once as a signed-in keepalive request, while the socket never answers', async () => {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    return Promise.resolve(Response.json({ status: 'success', value: { watched: true, resumeSeconds: null } }));
  });
  const client = new ConvexClient('https://omnarr.invalid', { webSocketConstructor: SilentSocket as unknown as typeof WebSocket });
  const connection = createConvexConnection(() => client);
  connection.setAuth(async () => 'session-jwt');
  await vi.waitFor(() => expect(client.getAuth()).toBeDefined());

  const answer = connection.mutationOutlivingPage(api.api.player.savePosition, { unitId: 'episode' as Id<'units'>, seconds: 3600 });

  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request).toMatchObject({ url: 'https://omnarr.invalid/api/mutation', method: 'POST', keepalive: true });
  expect(request!.headers.get('Authorization')).toBe('Bearer session-jwt');
  expect(await request!.json()).toMatchObject({ path: 'api/player:savePosition', args: [{ unitId: 'episode', seconds: 3600 }] });
  await expect(answer).resolves.toEqual({ watched: true, resumeSeconds: null });
  void client.close();
});
