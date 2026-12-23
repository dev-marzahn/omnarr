import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';
import { ConvexClient } from 'convex/browser';
import { afterEach, expect, test, vi } from 'vite-plus/test';

import { connectConvexAuth, type SessionAuth } from '../lib/convexAuth';
import { createConvexConnection } from '../lib/convexConnection';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function offlineClient() {
  const client = new ConvexClient('https://omnarr.invalid', { disabled: true });
  return { client, setAuth: vi.spyOn(client, 'setAuth') };
}

test('a client that replaces a signed-in one is signed in with the same token', async () => {
  const first = offlineClient();
  const replacement = offlineClient();
  const clients = [first.client, replacement.client];
  const connection = createConvexConnection(() => clients.shift()!);
  const fetchToken = async () => 'session-jwt';

  connection.setAuth(fetchToken);
  expect(replacement.setAuth).not.toHaveBeenCalled();
  connection.reconnect();

  expect(replacement.setAuth).toHaveBeenCalledOnce();
  const [replacementFetcher] = replacement.setAuth.mock.lastCall!;
  expect(await replacementFetcher({ forceRefreshToken: true })).toBe('session-jwt');
});

class SilentSocket extends EventTarget {
  public readyState = 0;
  public send() {}
  public close() {}
}

function scriptedConnection() {
  const sockets: ScriptedSocket[] = [];
  const sent: { type: string }[] = [];
  class ScriptedSocket extends SilentSocket {
    public onopen = () => {};
    public onclose = (_event: { code: number; reason: string }) => {};
    public onmessage = (_message: { data: string }) => {};
    public constructor() {
      super();
      sockets.push(this);
    }
    public override send(message?: string) {
      sent.push(JSON.parse(message!) as { type: string });
    }
    public override close() {
      this.onclose({ code: 1000, reason: '' });
    }
    public receive(message: object) {
      this.onmessage({ data: JSON.stringify(message) });
    }
  }
  const client = new ConvexClient('https://omnarr.invalid', { webSocketConstructor: ScriptedSocket as unknown as typeof WebSocket, logger: false });
  return { client, connection: createConvexConnection(() => client), sockets, sent };
}

const base64Url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (id: number) => `${base64Url({ alg: 'none' })}.${base64Url({ iat: 1, exp: 901, id })}.signature`;

const versionWith = (identity: number) => ({ querySet: 0, identity, ts: 'AAAAAAAAAAA=' });
const tokenConfirmed = (identity: number) => ({
  type: 'Transition',
  startVersion: versionWith(identity - 1),
  endVersion: versionWith(identity),
  modifications: [],
});

test.each([
  ['the first request for a new one fails', () => {}],
  ['the session changes while a new one is asked for', (changeSession: () => void) => changeSession()],
])('a rejected token is replaced and omnarr is online again, even when %s', async (_when, meanwhile) => {
  vi.useFakeTimers();
  const { client, connection, sockets } = scriptedConnection();
  let issued = 0;
  let changeSession = () => {};
  const token = vi.fn<SessionAuth['convex']['token']>(async () => ({ data: { token: jwt(++issued) } }));
  const listen: SessionAuth['$store']['listen'] = (_signal, listener) => void (changeSession = () => listener(true));
  connectConvexAuth(connection, { convex: { token }, $store: { listen } });
  await vi.advanceTimersByTimeAsync(0);
  sockets[0]!.onopen();
  sockets[0]!.receive(tokenConfirmed(1));

  token.mockResolvedValueOnce({ data: null, error: { status: 502 } });
  sockets[0]!.receive({ type: 'AuthError', error: 'expired', baseVersion: 1, authUpdateAttempted: false });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(token).toHaveBeenCalledTimes(2);
  meanwhile(changeSession);
  await vi.advanceTimersByTimeAsync(20_000);

  expect(sockets).toHaveLength(2);
  sockets[1]!.onopen();
  await vi.advanceTimersByTimeAsync(0);
  expect(connection.isAnswering.value).toBe(true);
  expect(client.getAuth()?.token).toBe(jwt(2));
  void client.close();
});

test('a change made before the session is known counts as unsaved until the server has it', async () => {
  const { client, connection } = scriptedConnection();
  let answerToken = (_token: string) => {};
  const token = new Promise<string>((resolve) => (answerToken = resolve));
  connection.setAuth(() => token);
  expect(connection.connectionState().hasInflightRequests).toBe(false);

  void connection.mutation(api.api.player.savePosition, { unitId: 'episode' as Id<'units'>, seconds: 3600 });
  expect(connection.connectionState().hasInflightRequests).toBe(true);
  answerToken(jwt(1));
  await vi.waitFor(() => expect(client.connectionState().hasInflightRequests).toBe(true));
  expect(connection.connectionState().hasInflightRequests).toBe(true);
  void client.close();
});

test('when the connection comes back before the session is known, no question reaches the server signed out', async () => {
  vi.useFakeTimers();
  const { client, connection, sockets, sent } = scriptedConnection();
  let answerToken = (_token: string) => {};
  connection.setAuth(() => new Promise((resolve) => (answerToken = resolve)));
  connection.onUpdate(
    api.api.player.unit,
    { unitId: 'episode' as Id<'units'> },
    () => {},
    () => {},
  );

  sockets[0]!.onclose({ code: 1006, reason: '' });
  await vi.advanceTimersByTimeAsync(5_000);
  sockets[1]!.onopen();
  await vi.advanceTimersByTimeAsync(0);
  expect(connection.isAnswering.value).toBe(true);
  answerToken('header.e30.signature');
  await vi.advanceTimersByTimeAsync(10);

  expect(sent.map(({ type }) => type)).toEqual(['Connect', 'ModifyQuerySet', 'Authenticate', 'ModifyQuerySet']);
  expect(sent[1]).toMatchObject({ modifications: [] });
  expect(sent[3]).toMatchObject({ modifications: [{ type: 'Add', udfPath: 'api/player:unit' }] });
  void client.close();
});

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
