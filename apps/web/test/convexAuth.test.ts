// A bug: right after sign-in, the library page's first query failed as
// unauthorized until a reload. The Convex client asked for a token once, at
// startup, before there was a session, and never again.
import { describe, expect, test, vi } from 'vite-plus/test';

import { connectConvexAuth, type ConvexAuthTarget, type SessionAuth } from '../lib/convexAuth';
import { RETRY_GAP_MS } from '../lib/serverStart';

/** A Better Auth client: a session that can start, and the signal it fires when it does. */
function fakeAuth() {
  let token: string | null = null;
  const listeners: ((value: boolean) => void)[] = [];
  const auth: SessionAuth = {
    convex: { token: async () => ({ data: token ? { token } : null }) },
    $store: { listen: (_signal, listener) => void listeners.push(listener) },
  };
  return {
    auth,
    signIn: (jwt: string) => {
      token = jwt;
      for (const listener of listeners) listener(true);
    },
    signOut: () => {
      token = null;
      for (const listener of listeners) listener(false);
    },
  };
}

/** A Convex client that, like ConvexClient, fetches a token only when setAuth is called. */
function fakeConvex() {
  const tokens: (string | null)[] = [];
  const pending: Promise<void>[] = [];
  const convex: ConvexAuthTarget = {
    setAuth: vi.fn((fetchToken: () => Promise<string | null | undefined>) => {
      pending.push(fetchToken().then((token) => void tokens.push(token ?? null)));
    }),
    untilConnected: () => Promise.resolve(),
  };
  return { convex, tokens, settled: () => Promise.all(pending) };
}

describe('connectConvexAuth', () => {
  test('a sign-in after the client started gives Convex the new session token, without a reload', async () => {
    const { auth, signIn } = fakeAuth();
    const { convex, tokens, settled } = fakeConvex();
    connectConvexAuth(convex, auth);
    await settled();
    expect(tokens).toEqual([null]);

    signIn('session-jwt');
    await settled();
    expect(tokens).toEqual([null, 'session-jwt']);
  });

  test('a sign-out drops the token', async () => {
    const { auth, signIn, signOut } = fakeAuth();
    const { convex, tokens, settled } = fakeConvex();
    connectConvexAuth(convex, auth);
    signIn('session-jwt');
    signOut();
    await settled();
    expect(tokens.at(-1)).toBeNull();
  });

  test.each([
    ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['fails', () => Promise.resolve({ data: null, error: { status: 502 } })],
  ])('while the server %s nobody counts as signed out: the token is asked for again once connected', async (_server, noAnswer) => {
    vi.useFakeTimers();
    try {
      const token = vi
        .fn<SessionAuth['convex']['token']>()
        .mockImplementationOnce(noAnswer)
        .mockResolvedValue({ data: { token: 'session-jwt' } });
      const { convex, tokens, settled } = fakeConvex();
      let connect = () => {};
      const untilConnected = () => new Promise<void>((resolve) => (connect = resolve));
      connectConvexAuth({ ...convex, untilConnected }, { convex: { token }, $store: { listen: () => {} } });

      await vi.advanceTimersByTimeAsync(RETRY_GAP_MS);
      expect(token).toHaveBeenCalledTimes(1);
      expect(tokens).toEqual([]);
      connect();
      await settled();
      expect(tokens).toEqual(['session-jwt']);
    } finally {
      vi.useRealTimers();
    }
  });
});
