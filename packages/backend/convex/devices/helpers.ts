import {
  CODE_LOOKUP_MAX_FAILURES,
  CODE_LOOKUP_WINDOW_MS,
  normalizeDeviceCode,
  PIN_LOCKOUT_ATTEMPTS,
  PIN_LOCKOUT_MS,
  PIN_SIGN_OUT_ATTEMPTS,
  Role,
  SignedInViewerDto,
  type PinChallengeFailure,
} from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { displayNameOf, type AuthUser } from '../lib/authAccounts';
import { sha256 } from '../lib/sha256';
import { removeViewerFromDevice } from './cleanup';
import { verifyPin } from './pinCrypto';
import { findSessionById } from './sessions';

export function toSignedInViewer(user: AuthUser): SignedInViewerDto | null {
  const role = Role.safeParse(user.role);
  if (!role.success || user.banned) return null;
  const username = displayNameOf(user);
  if (!username) return null;
  return SignedInViewerDto.parse({ id: user._id, username, role: role.data });
}

export async function findDeviceByToken(ctx: QueryCtx, deviceToken: string): Promise<Doc<'devices'> | null> {
  const tokenHash = await sha256(deviceToken);
  return await ctx.db
    .query('devices')
    .withIndex('by_token_hash', (q) => q.eq('tokenHash', tokenHash))
    .unique();
}

export async function callerDeviceMembership(ctx: QueryCtx): Promise<Doc<'deviceViewers'> | null> {
  const identity = await ctx.auth.getUserIdentity();
  const sessionId = typeof identity?.sessionId === 'string' ? identity.sessionId : undefined;
  if (!sessionId) return null;
  const session = await findSessionById(ctx, sessionId);
  if (!session) return null;
  return await ctx.db
    .query('deviceViewers')
    .withIndex('by_session_token', (q) => q.eq('sessionToken', session.token))
    .unique();
}

export type ResolvedDeviceCode = { ok: true; record: Doc<'deviceCodes'> } | { status: 'notFound' | 'expired' | 'used' | 'rateLimited' };

export async function resolveCodeForViewer(ctx: MutationCtx, viewerId: string, rawCode: string, now: number): Promise<ResolvedDeviceCode> {
  const existingAttempt = await ctx.db
    .query('deviceCodeAttempts')
    .withIndex('by_viewer', (q) => q.eq('viewerId', viewerId))
    .unique();
  const inWindow = existingAttempt !== null && now - existingAttempt.windowStart < CODE_LOOKUP_WINDOW_MS;
  if (inWindow && existingAttempt.failures >= CODE_LOOKUP_MAX_FAILURES) {
    return { status: 'rateLimited' };
  }

  const normalized = normalizeDeviceCode(rawCode);
  const record = normalized
    ? await ctx.db
        .query('deviceCodes')
        .withIndex('by_user_code', (q) => q.eq('userCode', normalized))
        .unique()
    : null;
  if (!record) {
    const failures = inWindow ? existingAttempt.failures + 1 : 1;
    const windowStart = inWindow ? existingAttempt.windowStart : now;
    if (existingAttempt) {
      await ctx.db.patch(existingAttempt._id, { failures, windowStart });
    } else {
      await ctx.db.insert('deviceCodeAttempts', { viewerId, failures, windowStart });
    }
    return { status: failures >= CODE_LOOKUP_MAX_FAILURES ? 'rateLimited' : 'notFound' };
  }

  if (record.status !== 'pending') return { status: 'used' };
  if (now >= record.expiresAt) return { status: 'expired' };
  return { ok: true, record };
}

export async function activeLock(ctx: QueryCtx, deviceId: Id<'devices'>, viewerId: string, now: number): Promise<number | null> {
  const attempt = await ctx.db
    .query('devicePinAttempts')
    .withIndex('by_device_viewer', (q) => q.eq('deviceId', deviceId).eq('viewerId', viewerId))
    .unique();
  return attempt?.lockedUntil && attempt.lockedUntil > now ? attempt.lockedUntil : null;
}

export async function verifyPinWithThrottle(
  ctx: MutationCtx,
  deviceId: Id<'devices'>,
  viewerId: string,
  pinHash: string,
  pin: string,
  now: number,
): Promise<{ ok: true } | PinChallengeFailure> {
  const lockedUntilNow = await activeLock(ctx, deviceId, viewerId, now);
  if (lockedUntilNow !== null) return { error: 'locked', lockedUntil: lockedUntilNow };

  const existing = await ctx.db
    .query('devicePinAttempts')
    .withIndex('by_device_viewer', (q) => q.eq('deviceId', deviceId).eq('viewerId', viewerId))
    .unique();

  if (await verifyPin(pin, pinHash)) {
    if (existing) await ctx.db.delete(existing._id);
    return { ok: true };
  }

  const failures = (existing?.failures ?? 0) + 1;
  if (failures >= PIN_SIGN_OUT_ATTEMPTS) {
    await removeViewerFromDevice(ctx, deviceId, viewerId);
    return { error: 'signedOut' };
  }
  const triggersSingleLock = failures === PIN_LOCKOUT_ATTEMPTS;
  const lockedUntil = triggersSingleLock ? now + PIN_LOCKOUT_MS : undefined;
  if (existing) {
    await ctx.db.patch(existing._id, { failures, lockedUntil, updatedAt: now });
  } else {
    await ctx.db.insert('devicePinAttempts', {
      deviceId,
      viewerId,
      failures,
      lockedUntil,
      updatedAt: now,
    });
  }
  if (triggersSingleLock && lockedUntil !== undefined) return { error: 'locked', lockedUntil };
  const nextThreshold = failures < PIN_LOCKOUT_ATTEMPTS ? PIN_LOCKOUT_ATTEMPTS : PIN_SIGN_OUT_ATTEMPTS;
  return { error: 'wrongPin', attemptsRemaining: nextThreshold - failures };
}
