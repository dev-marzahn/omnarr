// What the route middleware decides from (whether there is a session, and
// setup.state), kept between page changes. Fetching both on every click put
// an HTTP round trip and a query in front of every page, and on a busy
// server a click waited seconds for them. setup.state is a live
// subscription; a session, once seen, is kept until Better Auth signals a
// sign-in or sign-out (in this tab or another). A page change then waits on
// the network only when there is no session yet, or on the pages that
// change it (sign-in, setup).

import { Role, type SetupState } from '@omnarr/contracts';

export const sessionRole = (user: { role?: unknown } | null | undefined): Role | null => (user ? (Role.safeParse(user.role).data ?? null) : null);

export type SessionSource = {
  fetch(signal?: AbortSignal): Promise<Role | null>;
  onChange(listener: () => void): void;
};

/** setup.state as a live query; returns its unsubscribe. */
export type StateSource = {
  subscribe(onValue: (state: SetupState) => void, onError: (error: unknown) => void): () => void;
};

export type Inputs = { role: Role | null; state: SetupState };

export type RouteInputs = {
  read(options?: { fresh?: boolean; signal?: AbortSignal }): Promise<Inputs>;
  recheck(): Promise<Inputs | undefined>;
  resubscribe(): void;
};

export function createRouteInputs(
  session: SessionSource,
  setup: StateSource,
  {
    settleMs = 2000,
    recheckMs = 60_000,
    viewerRecheckMs = 5_000,
    now = Date.now,
  }: { settleMs?: number; recheckMs?: number; viewerRecheckMs?: number; now?: () => number } = {},
): RouteInputs {
  let kept: Role | null = null;
  let checkedAt = 0;
  let state: SetupState | undefined;
  let failure: unknown;
  const waiting = new Set<() => void>();

  let unsubscribe: () => void;
  const subscribe = () => {
    unsubscribe = setup.subscribe(
      (value) => {
        state = value;
        failure = undefined;
        for (const wake of waiting) wake();
      },
      (error) => {
        failure = error;
        for (const wake of waiting) wake();
      },
    );
  };
  const resubscribe = () => {
    unsubscribe();
    state = undefined;
    failure = undefined;
    subscribe();
  };
  subscribe();
  session.onChange(() => {
    kept = null;
  });

  /** Resolves once `ready()` holds, checked on each setup.state update, or after `timeoutMs`. */
  const until = (ready: () => boolean, timeoutMs = Infinity) =>
    new Promise<void>((resolve) => {
      if (ready()) return resolve();
      const timer = Number.isFinite(timeoutMs) ? setTimeout(done, timeoutMs) : undefined;
      function done() {
        clearTimeout(timer);
        waiting.delete(check);
        resolve();
      }
      function check() {
        if (ready()) done();
      }
      waiting.add(check);
    });

  async function check(signal?: AbortSignal): Promise<Role | null> {
    checkedAt = now();
    kept = await session.fetch(signal);
    return kept;
  }

  const adminWithoutStep = (role: Role | null) => role === 'admin' && state !== undefined && state.adminExists && state.step === undefined;

  async function withState(role: Role | null, justSignedIn = false): Promise<Inputs> {
    // A failed setup.state is asked again on the next page change, as a one-shot query was: a
    // passing error (the server restarting) must not send every later page to sign-in.
    if (failure !== undefined) resubscribe();
    await until(() => state !== undefined || failure !== undefined);
    if (failure !== undefined) throw failure;
    if (justSignedIn) await until(() => !adminWithoutStep(role), settleMs);
    return { role, state: state! };
  }

  async function read({ fresh = false, signal }: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<Inputs> {
    if (kept && !fresh) return withState(kept);
    const wasKept = kept;
    const role = await check(signal);
    return withState(role, role !== null && !wasKept);
  }

  let rechecking: Promise<Inputs | undefined> | undefined;

  async function recheck(): Promise<Inputs | undefined> {
    if (!kept || rechecking) return undefined;
    const interval = kept === 'viewer' ? viewerRecheckMs : recheckMs;
    if (!adminWithoutStep(kept) && now() - checkedAt < interval) return undefined;
    checkedAt = now();
    const asked = kept;
    rechecking = (async () => {
      const role = await session.fetch().catch(() => asked);
      if (role === asked) return undefined;
      if (kept === asked) kept = role;
      return withState(role);
    })().finally(() => (rechecking = undefined));
    return rechecking;
  }

  return { read, recheck, resubscribe };
}
