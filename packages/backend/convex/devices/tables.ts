import { DeviceCodeStatus } from '@omnarr/contracts';
import { zodToConvex } from 'convex-helpers/server/zod4';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';

export const deviceTables = {
  devices: defineTable({
    tokenHash: v.string(),
    name: v.optional(v.string()),
    kind: v.optional(v.string()),
    model: v.optional(v.string()),
    createdAt: v.number(),
    lastSeenAt: v.number(),
  }).index('by_token_hash', ['tokenHash']),

  deviceCodes: defineTable({
    userCode: v.string(),
    pollTokenHash: v.string(),
    deviceId: v.optional(v.id('devices')),
    deviceKind: v.optional(v.string()),
    deviceModel: v.optional(v.string()),
    approvedDeviceName: v.optional(v.string()),
    status: zodToConvex(DeviceCodeStatus),
    approvedViewerId: v.optional(v.string()),
    approvedByUserId: v.optional(v.string()),
    approvedAt: v.optional(v.number()),
    createdAt: v.number(),
    expiresAt: v.number(),
    lastPolledAt: v.optional(v.number()),
  })
    .index('by_user_code', ['userCode'])
    .index('by_poll_token_hash', ['pollTokenHash'])
    .index('by_device', ['deviceId'])
    .index('by_approved_viewer', ['approvedViewerId'])
    .index('by_expires_at', ['expiresAt'])
    .index('by_status', ['status']),

  deviceCodeAttempts: defineTable({
    viewerId: v.string(),
    windowStart: v.number(),
    failures: v.number(),
  })
    .index('by_viewer', ['viewerId'])
    .index('by_window_start', ['windowStart']),

  deviceViewers: defineTable({
    deviceId: v.id('devices'),
    viewerId: v.string(),
    sessionToken: v.string(),
    addedAt: v.number(),
    lastActiveAt: v.number(),
  })
    .index('by_device', ['deviceId'])
    .index('by_viewer', ['viewerId'])
    .index('by_device_viewer', ['deviceId', 'viewerId'])
    .index('by_session_token', ['sessionToken']),

  viewerPins: defineTable({
    viewerId: v.string(),
    pinHash: v.string(),
    updatedAt: v.number(),
  }).index('by_viewer', ['viewerId']),

  devicePinAttempts: defineTable({
    deviceId: v.id('devices'),
    viewerId: v.string(),
    failures: v.number(),
    lockedUntil: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('by_device_viewer', ['deviceId', 'viewerId'])
    .index('by_device', ['deviceId'])
    .index('by_viewer', ['viewerId']),
};
