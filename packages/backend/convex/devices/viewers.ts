import {
  DeviceCall,
  deviceDisplayName,
  DeviceListResult,
  DeviceSummaryDto,
  DeviceViewerDto,
  DeviceViewerList,
  MAX_LISTED_DEVICES,
  RemoveDeviceViewerRequest,
  RemoveDeviceViewerResult,
  RevokeDeviceRequest,
  RevokeDeviceResult,
  Role,
  SignOutAllResult,
  SwitchDeviceViewerRequest,
  SwitchDeviceViewerResult,
} from '@omnarr/contracts';

import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { findUser } from '../lib/authAccounts';
import { deviceMutation, deviceQuery, viewerMutation, viewerQuery } from '../lib/functions';
import { removeViewerFromDevice, revokeWholeDevice } from './cleanup';
import { activeLock, findDeviceByToken, toSignedInViewer, verifyPinWithThrottle } from './helpers';
import { createDeviceExchangeToken, findActiveSession } from './sessions';

async function activeViewerOf(ctx: QueryCtx, membership: Doc<'deviceViewers'>, now: number) {
  const user = await findUser(ctx, '_id', membership.viewerId);
  const viewer = user ? toSignedInViewer(user) : null;
  if (!viewer) return null;
  const session = await findActiveSession(ctx, membership.sessionToken, now);
  return session ? viewer : null;
}

export const listViewers = deviceQuery({
  args: {},
  returns: DeviceViewerList,
  handler: async (ctx): Promise<DeviceViewerList> => {
    const now = Date.now();
    const memberships = (
      await ctx.db
        .query('deviceViewers')
        .withIndex('by_device', (q) => q.eq('deviceId', ctx.device.id))
        .collect()
    ).sort((a, b) => a.addedAt - b.addedAt);

    const viewers: DeviceViewerDto[] = [];
    for (const membership of memberships) {
      const viewer = await activeViewerOf(ctx, membership, now);
      if (!viewer) continue;
      const pin = await ctx.db
        .query('viewerPins')
        .withIndex('by_viewer', (q) => q.eq('viewerId', membership.viewerId))
        .unique();
      const lockedUntil = await activeLock(ctx, ctx.device.id, membership.viewerId, now);
      viewers.push({
        id: viewer.id,
        username: viewer.username,
        hasPin: pin !== null,
        lockedUntil,
      });
    }
    return viewers;
  },
});

export const switchViewer = deviceMutation({
  args: SwitchDeviceViewerRequest.shape,
  returns: SwitchDeviceViewerResult,
  handler: async (ctx, { viewerId, pin }): Promise<SwitchDeviceViewerResult> => {
    const membership = await ctx.db
      .query('deviceViewers')
      .withIndex('by_device_viewer', (q) => q.eq('deviceId', ctx.device.id).eq('viewerId', viewerId))
      .unique();
    if (!membership) return { error: 'notOnDevice' };

    const now = Date.now();
    const viewer = await activeViewerOf(ctx, membership, now);
    if (!viewer) {
      await removeViewerFromDevice(ctx, ctx.device.id, viewerId);
      return { error: 'sessionEnded' };
    }

    const pinRow = await ctx.db
      .query('viewerPins')
      .withIndex('by_viewer', (q) => q.eq('viewerId', viewerId))
      .unique();
    if (pinRow) {
      const lockedUntil = await activeLock(ctx, ctx.device.id, viewerId, now);
      if (lockedUntil !== null) return { error: 'locked', lockedUntil };
      if (pin === undefined) return { error: 'pinRequired' };
      const check = await verifyPinWithThrottle(ctx, ctx.device.id, viewerId, pinRow.pinHash, pin, now);
      if (!('ok' in check)) return check;
    }

    await ctx.db.patch(membership._id, { lastActiveAt: now });
    await ctx.db.patch(ctx.device.id, { lastSeenAt: now });
    const oneTimeToken = await createDeviceExchangeToken(ctx, membership.sessionToken);
    return { ok: true, oneTimeToken, viewer };
  },
});

export const removeViewer = deviceMutation({
  args: RemoveDeviceViewerRequest.shape,
  returns: RemoveDeviceViewerResult,
  handler: async (ctx, { viewerId }): Promise<RemoveDeviceViewerResult> => {
    const removed = await removeViewerFromDevice(ctx, ctx.device.id, viewerId);
    return removed ? { ok: true } : { error: 'notOnDevice' };
  },
});

export const signOutAll = deviceMutation({
  args: {},
  returns: SignOutAllResult,
  handler: async (ctx): Promise<SignOutAllResult> => {
    await revokeWholeDevice(ctx, ctx.device.id);
    return { ok: true };
  },
});

export const signOut = viewerMutation({
  args: DeviceCall.shape,
  returns: RemoveDeviceViewerResult,
  handler: async (ctx, { deviceToken }): Promise<RemoveDeviceViewerResult> => {
    const device = await findDeviceByToken(ctx, deviceToken);
    if (!device) return { error: 'notOnDevice' };
    const removed = await removeViewerFromDevice(ctx, device._id, ctx.viewer.id);
    return removed ? { ok: true } : { error: 'notOnDevice' };
  },
});

async function summarizeDevice(ctx: QueryCtx, device: Doc<'devices'>, memberships: Doc<'deviceViewers'>[], now: number): Promise<DeviceSummaryDto | null> {
  const viewers: { id: string; username: string }[] = [];
  for (const membership of memberships) {
    const viewer = await activeViewerOf(ctx, membership, now);
    if (viewer) viewers.push({ id: viewer.id, username: viewer.username });
  }
  if (viewers.length === 0) return null;
  const name = device.name ?? null;
  const kind = device.kind ?? null;
  const model = device.model ?? null;
  return {
    id: device._id,
    name,
    kind,
    model,
    displayName: deviceDisplayName({ name, kind, model }),
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    viewers,
  };
}

export const listDevices = viewerQuery({
  args: {},
  returns: DeviceListResult,
  handler: async (ctx): Promise<DeviceListResult> => {
    const now = Date.now();
    const entries: { device: Doc<'devices'>; memberships: Doc<'deviceViewers'>[] }[] = [];
    let truncated = false;

    if (ctx.viewer.role === Role.enum.admin) {
      const rows = await ctx.db
        .query('devices')
        .order('desc')
        .take(MAX_LISTED_DEVICES + 1);
      truncated = rows.length > MAX_LISTED_DEVICES;
      for (const device of rows.slice(0, MAX_LISTED_DEVICES)) {
        const memberships = await ctx.db
          .query('deviceViewers')
          .withIndex('by_device', (q) => q.eq('deviceId', device._id))
          .collect();
        entries.push({ device, memberships });
      }
    } else {
      const memberships = await ctx.db
        .query('deviceViewers')
        .withIndex('by_viewer', (q) => q.eq('viewerId', ctx.viewer.id))
        .take(MAX_LISTED_DEVICES + 1);
      truncated = memberships.length > MAX_LISTED_DEVICES;
      for (const membership of memberships.slice(0, MAX_LISTED_DEVICES)) {
        const device = await ctx.db.get(membership.deviceId);
        if (device) entries.push({ device, memberships: [membership] });
      }
    }

    const devices: DeviceSummaryDto[] = [];
    for (const { device, memberships } of entries) {
      const summary = await summarizeDevice(ctx, device, memberships, now);
      if (summary) devices.push(summary);
    }
    return { devices, truncated };
  },
});

export const revokeDevice = viewerMutation({
  args: RevokeDeviceRequest.shape,
  returns: RevokeDeviceResult,
  handler: async (ctx, { deviceId, viewerId }): Promise<RevokeDeviceResult> => {
    const id = ctx.db.normalizeId('devices', deviceId);
    if (!id) return { error: 'notFound' };

    if (ctx.viewer.role === Role.enum.admin) {
      const removed = viewerId ? await removeViewerFromDevice(ctx, id, viewerId) : await revokeWholeDevice(ctx, id);
      return removed ? { ok: true } : { error: 'notFound' };
    }

    if (viewerId && viewerId !== ctx.viewer.id) return { error: 'forbidden' };
    const removed = await removeViewerFromDevice(ctx, id, ctx.viewer.id);
    return removed ? { ok: true } : { error: 'notFound' };
  },
});
