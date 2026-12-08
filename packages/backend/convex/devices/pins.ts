import {
  AdminClearPinRequest,
  AdminClearPinResult,
  ClearPinRequest,
  ClearPinResult,
  pinRefusal,
  PinStatusDto,
  SetPinRequest,
  SetPinResult,
  type PinChallengeFailure,
} from '@omnarr/contracts';

import type { MutationCtx } from '../_generated/server';
import { adminMutation, viewerMutation, viewerQuery } from '../lib/functions';
import { viewerAccount } from '../viewers/accounts';
import { clearViewerPinAttempts, clearViewerPinRows } from './cleanup';
import { activeLock, callerDeviceMembership, verifyPinWithThrottle } from './helpers';
import { hashPin } from './pinCrypto';

async function checkDeviceCurrentPin(
  ctx: MutationCtx,
  viewerId: string,
  existingPinHash: string | null,
  currentPin: string | undefined,
  now: number,
): Promise<{ ok: true } | { error: 'currentPinRequired' } | PinChallengeFailure> {
  if (existingPinHash === null) return { ok: true };
  const membership = await callerDeviceMembership(ctx);
  if (!membership) return { ok: true };

  const lockedUntil = await activeLock(ctx, membership.deviceId, viewerId, now);
  if (lockedUntil !== null) return { error: 'locked', lockedUntil };
  if (currentPin === undefined) return { error: 'currentPinRequired' };
  return await verifyPinWithThrottle(ctx, membership.deviceId, viewerId, existingPinHash, currentPin, now);
}

export const pinStatus = viewerQuery({
  args: {},
  returns: PinStatusDto,
  handler: async (ctx): Promise<PinStatusDto> => {
    const existing = await ctx.db
      .query('viewerPins')
      .withIndex('by_viewer', (q) => q.eq('viewerId', ctx.viewer.id))
      .unique();
    return { hasPin: existing !== null };
  },
});

export const setPin = viewerMutation({
  args: SetPinRequest.shape,
  returns: SetPinResult,
  handler: async (ctx, { pin, currentPin }): Promise<SetPinResult> => {
    const refusal = pinRefusal(pin);
    if (refusal) return { error: refusal };

    const now = Date.now();
    const existing = await ctx.db
      .query('viewerPins')
      .withIndex('by_viewer', (q) => q.eq('viewerId', ctx.viewer.id))
      .unique();
    const check = await checkDeviceCurrentPin(ctx, ctx.viewer.id, existing?.pinHash ?? null, currentPin, now);
    if (!('ok' in check)) return check;

    const pinHash = await hashPin(pin);
    if (existing) {
      await ctx.db.patch(existing._id, { pinHash, updatedAt: now });
    } else {
      await ctx.db.insert('viewerPins', { viewerId: ctx.viewer.id, pinHash, updatedAt: now });
    }
    await clearViewerPinAttempts(ctx, ctx.viewer.id);
    return { ok: true };
  },
});

export const clearPin = viewerMutation({
  args: ClearPinRequest.shape,
  returns: ClearPinResult,
  handler: async (ctx, { currentPin }): Promise<ClearPinResult> => {
    const now = Date.now();
    const existing = await ctx.db
      .query('viewerPins')
      .withIndex('by_viewer', (q) => q.eq('viewerId', ctx.viewer.id))
      .unique();
    const check = await checkDeviceCurrentPin(ctx, ctx.viewer.id, existing?.pinHash ?? null, currentPin, now);
    if (!('ok' in check)) return check;

    await clearViewerPinRows(ctx, ctx.viewer.id);
    return { ok: true };
  },
});

export const adminClearPin = adminMutation({
  args: AdminClearPinRequest.shape,
  returns: AdminClearPinResult,
  handler: async (ctx, { viewerId }): Promise<AdminClearPinResult> => {
    const found = await viewerAccount(ctx, viewerId);
    if ('error' in found) return found;
    await clearViewerPinRows(ctx, viewerId);
    return { ok: true };
  },
});
