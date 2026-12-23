// Authenticates the Convex client with the Better Auth session's JWT. The
// client fetches a token only when `setAuth` is called (and again when one
// expires), so it is called again whenever the session changes: a sign-in
// after the app started would otherwise leave the client unauthenticated
// until a reload.

import { attemptLimitMs, delay, RETRY_GAP_MS } from './serverStart';

export type ConvexAuthTarget = {
  setAuth(fetchToken: () => Promise<string | null>): void;
  untilConnected(signal: AbortSignal): Promise<unknown>;
};

const LONGEST_WAIT_FOR_CONNECTION_MS = 10_000;

type TokenAnswer = { data?: { token: string } | null; error?: { status: number } | null };

/** The part of the Better Auth client this needs: the Convex token, and the signal sign-in and sign-out fire. */
export type SessionAuth = {
  convex: { token(options: { fetchOptions: { throw: false; signal: AbortSignal } }): Promise<TokenAnswer> };
  $store: { listen(signal: '$sessionSignal', listener: (value: boolean) => void): unknown };
};

async function askForToken(auth: SessionAuth, limitMs: number): Promise<string | null> {
  const controller = new AbortController();
  const limit = setTimeout(() => controller.abort(), limitMs);
  try {
    const { data, error } = await auth.convex.token({ fetchOptions: { throw: false, signal: controller.signal } });
    if (error && error.status >= 500) throw new Error(`The server failed with ${error.status}`);
    return data?.token ?? null;
  } finally {
    clearTimeout(limit);
  }
}

async function connectedOrWaitedLongEnough(convex: ConvexAuthTarget): Promise<void> {
  const giveUp = new AbortController();
  const connected = convex.untilConnected(giveUp.signal).catch(() => undefined);
  await Promise.race([connected, delay(LONGEST_WAIT_FOR_CONNECTION_MS)]);
  giveUp.abort();
}

export function connectConvexAuth(convex: ConvexAuthTarget, auth: SessionAuth): void {
  let asking: Promise<string | null> | undefined;

  async function askUntilAnswered(): Promise<string | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await askForToken(auth, attemptLimitMs(attempt));
      } catch {
        await delay(RETRY_GAP_MS);
        await connectedOrWaitedLongEnough(convex);
      }
    }
  }

  function fetchToken(): Promise<string | null> {
    if (asking) return asking;
    const answer = askUntilAnswered().finally(() => {
      if (asking === answer) asking = undefined;
    });
    asking = answer;
    return answer;
  }

  convex.setAuth(fetchToken);
  auth.$store.listen('$sessionSignal', () => {
    asking = undefined;
    convex.setAuth(fetchToken);
  });
}
