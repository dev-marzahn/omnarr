// The wrappers every public function is built from: the
// four, plus `adminAction` for admin calls that need HTTP (metadata and indexers)
// or read a whole table in pages (the library's size).
// Each checks the caller, takes Zod schemas from @omnarr/contracts for `args`
// and `returns`, requires `returns`, and marks the function with `__wrapped`
// for api.test.ts.
import { DeviceCall, PROTOCOL_VERSION, Role, WorkerCall, type WorkerErrorCode } from '@omnarr/contracts';
import { zCustomAction, zCustomMutation, zCustomQuery, zodToConvexFields } from 'convex-helpers/server/zod4';
import { ConvexError } from 'convex/values';

import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { action, mutation, query, type QueryCtx } from '../_generated/server';
import { authComponent } from '../auth';
import { findDeviceByToken } from '../devices/helpers';

export type WrapperKind =
  | 'adminQuery'
  | 'adminMutation'
  | 'adminAction'
  | 'viewerQuery'
  | 'viewerMutation'
  | 'deviceQuery'
  | 'deviceMutation'
  | 'codeFlowMutation'
  | 'workerQuery'
  | 'workerMutation'
  | 'setupQuery'
  | 'setupAction';

/** Thrown to a caller the wrappers turn away, or by worker functions (`WorkerErrorCode`). */
export const workerError = (code: WorkerErrorCode, extra: Record<string, string | number> = {}) => new ConvexError({ code, ...extra });

/**
 * Compares two strings in time that depends only on `expected`'s length, so a
 * caller can't find the token one character at a time.
 */
export function constantTimeEqual(actual: string, expected: string): boolean {
  let diff = actual.length ^ expected.length;
  // charCodeAt past the end is NaN, which `|` treats as 0.
  for (let i = 0; i < expected.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 && expected.length > 0;
}

/** Extra options a worker function can declare next to `args`, `returns` and `handler`. */
type WorkerExtra = {
  /** Only `worker.connect`: it answers a version mismatch instead of throwing. */
  acceptAnyProtocolVersion?: boolean;
};

const checkWorker = ({ workerToken, protocolVersion }: WorkerCall, extra: WorkerExtra) => {
  const expected = process.env.WORKER_TOKEN;
  if (!expected || !constantTimeEqual(workerToken, expected)) throw workerError('unauthorized');
  if (!extra.acceptAnyProtocolVersion && protocolVersion !== PROTOCOL_VERSION) {
    throw workerError('protocolMismatch', { expectedVersion: PROTOCOL_VERSION });
  }
  return { ctx: { worker: { protocolVersion } }, args: {} };
};

const workerArgs = zodToConvexFields(WorkerCall.shape);
const deviceArgs = zodToConvexFields(DeviceCall.shape);

type AuthCtx = Parameters<typeof authComponent.safeGetAuthUser>[0];

const unauthorized = () => new ConvexError({ code: 'unauthorized' });

type DeviceContext = { id: Id<'devices'>; name: string | null };

const checkDeviceDb = async (ctx: QueryCtx, { deviceToken }: DeviceCall): Promise<{ ctx: { device: DeviceContext }; args: Record<string, never> }> => {
  const device = await findDeviceByToken(ctx, deviceToken);
  if (!device) throw unauthorized();
  return { ctx: { device: { id: device._id, name: device.name ?? null } }, args: {} };
};

const signedInAccount = async (ctx: AuthCtx) => {
  const user = await authComponent.safeGetAuthUser(ctx);
  const role = Role.safeParse(user?.role);
  if (!user || !role.success || user.banned) throw unauthorized();
  return { user, role: role.data };
};

const checkAdmin = async (ctx: AuthCtx) => {
  const { user, role } = await signedInAccount(ctx);
  if (role !== Role.enum.admin) throw unauthorized();
  return { ctx: { user: { id: user._id, username: user.username ?? null } }, args: {} };
};

const checkViewer = async (ctx: AuthCtx) => {
  const { user, role } = await signedInAccount(ctx);
  return { ctx: { viewer: { id: user._id, role } }, args: {} };
};

const rawAdminQuery = zCustomQuery(query, { args: {}, input: checkAdmin });
const rawAdminMutation = zCustomMutation(mutation, { args: {}, input: checkAdmin });
const rawAdminAction = zCustomAction(action, { args: {}, input: checkAdmin });
const rawWorkerQuery = zCustomQuery(query, { args: workerArgs, input: (_ctx, args, extra: WorkerExtra) => checkWorker(args, extra) });
const rawWorkerMutation = zCustomMutation(mutation, { args: workerArgs, input: (_ctx, args, extra: WorkerExtra) => checkWorker(args, extra) });

/**
 * Wraps a builder so that a definition without `returns` fails when the
 * module loads (so the push fails), and the result carries the marker.
 */
function marked<Builder extends (definition: never) => object>(kind: WrapperKind, builder: Builder): Builder {
  const wrapped = (definition: { returns?: unknown }) => {
    if (definition.returns === undefined) throw new Error(`${kind}: every public function declares a returns schema`);
    return Object.assign(builder(definition as never), { __wrapped: kind });
  };
  return wrapped as unknown as Builder;
}

export const adminQuery = marked('adminQuery', rawAdminQuery);
export const adminMutation = marked('adminMutation', rawAdminMutation);
/**
 * For admin calls that make an outside HTTP request (metadata, TMDB, and
 * indexers), or that read a whole table in pages, too much for one query
 * (`system.librarySize`).
 */
export const adminAction = marked('adminAction', rawAdminAction);
export const viewerQuery = marked('viewerQuery', zCustomQuery(query, { args: {}, input: checkViewer }));
export const viewerMutation = marked('viewerMutation', zCustomMutation(mutation, { args: {}, input: checkViewer }));
export const deviceQuery = marked('deviceQuery', zCustomQuery(query, { args: deviceArgs, input: checkDeviceDb }));
export const deviceMutation = marked('deviceMutation', zCustomMutation(mutation, { args: deviceArgs, input: checkDeviceDb }));
export const codeFlowMutation = marked('codeFlowMutation', zCustomMutation(mutation, { args: {}, input: async () => ({ ctx: {}, args: {} }) }));
export const workerQuery = marked('workerQuery', rawWorkerQuery);
export const workerMutation = marked('workerMutation', rawWorkerMutation);

/**
 * First run's two functions that run before any account exists: no session
 * and no worker token. Only `setup.state` and
 * `setup.createAdmin` use them (api.test.ts).
 */
const noCaller = { args: {}, input: async () => ({ ctx: {}, args: {} }) };
export const setupQuery = marked('setupQuery', zCustomQuery(query, noCaller));
const rawSetupAction = zCustomAction(action, noCaller);
/** Answers `{ error: 'adminExists' }` without calling the handler once an admin exists. */
export const setupAction = marked('setupAction', ((definition: {
  handler: (ctx: { runQuery: (ref: unknown) => Promise<unknown> }, args: unknown) => unknown;
}) =>
  rawSetupAction({
    ...definition,
    handler: async (ctx: { runQuery: (ref: unknown) => Promise<unknown> }, args: unknown) =>
      (await ctx.runQuery(internal.setup.settings.adminExists)) ? { error: 'adminExists' } : definition.handler(ctx, args),
  } as never)) as unknown as typeof rawSetupAction);
