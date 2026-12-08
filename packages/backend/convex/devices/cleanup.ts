import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { deleteDeviceSession } from './sessions';

async function deleteDeviceResources(ctx: MutationCtx, deviceId: Id<'devices'>): Promise<void> {
  const codes = await ctx.db
    .query('deviceCodes')
    .withIndex('by_device', (q) => q.eq('deviceId', deviceId))
    .collect();
  for (const code of codes) await ctx.db.delete(code._id);

  const attempts = await ctx.db
    .query('devicePinAttempts')
    .withIndex('by_device', (q) => q.eq('deviceId', deviceId))
    .collect();
  for (const attempt of attempts) await ctx.db.delete(attempt._id);

  const device = await ctx.db.get(deviceId);
  if (device) await ctx.db.delete(deviceId);
}

async function deleteDeviceIfEmpty(ctx: MutationCtx, deviceId: Id<'devices'>): Promise<void> {
  const remaining = await ctx.db
    .query('deviceViewers')
    .withIndex('by_device', (q) => q.eq('deviceId', deviceId))
    .first();
  if (!remaining) await deleteDeviceResources(ctx, deviceId);
}

async function dropMembership(ctx: MutationCtx, row: Doc<'deviceViewers'>): Promise<void> {
  await deleteDeviceSession(ctx, row.sessionToken);
  await ctx.db.delete(row._id);
  const attempt = await ctx.db
    .query('devicePinAttempts')
    .withIndex('by_device_viewer', (q) => q.eq('deviceId', row.deviceId).eq('viewerId', row.viewerId))
    .unique();
  if (attempt) await ctx.db.delete(attempt._id);
}

export async function removeViewerFromDevice(ctx: MutationCtx, deviceId: Id<'devices'>, viewerId: string): Promise<boolean> {
  const row = await ctx.db
    .query('deviceViewers')
    .withIndex('by_device_viewer', (q) => q.eq('deviceId', deviceId).eq('viewerId', viewerId))
    .unique();
  if (!row) return false;
  await dropMembership(ctx, row);
  await deleteDeviceIfEmpty(ctx, deviceId);
  return true;
}

export async function revokeWholeDevice(ctx: MutationCtx, deviceId: Id<'devices'>): Promise<boolean> {
  const device = await ctx.db.get(deviceId);
  if (!device) return false;
  const rows = await ctx.db
    .query('deviceViewers')
    .withIndex('by_device', (q) => q.eq('deviceId', deviceId))
    .collect();
  for (const row of rows) await dropMembership(ctx, row);
  await deleteDeviceResources(ctx, deviceId);
  return true;
}

export async function clearViewerPinAttempts(ctx: MutationCtx, viewerId: string): Promise<void> {
  const attempts = await ctx.db
    .query('devicePinAttempts')
    .withIndex('by_viewer', (q) => q.eq('viewerId', viewerId))
    .collect();
  for (const attempt of attempts) await ctx.db.delete(attempt._id);
}

export async function clearViewerPinRows(ctx: MutationCtx, viewerId: string): Promise<void> {
  const pin = await ctx.db
    .query('viewerPins')
    .withIndex('by_viewer', (q) => q.eq('viewerId', viewerId))
    .unique();
  if (pin) await ctx.db.delete(pin._id);
  await clearViewerPinAttempts(ctx, viewerId);
}

export async function signOutViewerFromAllDevices(ctx: MutationCtx, viewerId: string): Promise<void> {
  const memberships = await ctx.db
    .query('deviceViewers')
    .withIndex('by_viewer', (q) => q.eq('viewerId', viewerId))
    .collect();
  const affectedDevices = new Set<Id<'devices'>>();
  for (const membership of memberships) {
    affectedDevices.add(membership.deviceId);
    await dropMembership(ctx, membership);
  }
  await clearViewerPinAttempts(ctx, viewerId);
  for (const deviceId of affectedDevices) await deleteDeviceIfEmpty(ctx, deviceId);
}

export async function forgetViewerDevices(ctx: MutationCtx, viewerId: string): Promise<void> {
  await signOutViewerFromAllDevices(ctx, viewerId);
  await clearViewerPinRows(ctx, viewerId);

  const codeAttempt = await ctx.db
    .query('deviceCodeAttempts')
    .withIndex('by_viewer', (q) => q.eq('viewerId', viewerId))
    .unique();
  if (codeAttempt) await ctx.db.delete(codeAttempt._id);

  const codes = await ctx.db
    .query('deviceCodes')
    .withIndex('by_approved_viewer', (q) => q.eq('approvedViewerId', viewerId))
    .collect();
  for (const code of codes) await ctx.db.delete(code._id);
}
