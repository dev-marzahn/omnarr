import {
  ApproveDeviceCodeRequest,
  ApproveDeviceCodeResult,
  DEVICE_CODE_LIFETIME_MS,
  DEVICE_CODE_POLL_INTERVAL_MS,
  formatDeviceCode,
  LookupDeviceCodeRequest,
  LookupDeviceCodeResult,
  MAX_PENDING_DEVICE_CODES,
  normalizeDeviceName,
  PollDeviceCodeRequest,
  PollDeviceCodeResult,
  RequestDeviceCodeRequest,
  RequestDeviceCodeResult,
  Role,
  type SignedInViewerDto,
} from '@omnarr/contracts';

import type { Id } from '../_generated/dataModel';
import { everyUser, findUser } from '../lib/authAccounts';
import { codeFlowMutation, viewerMutation } from '../lib/functions';
import { sha256 } from '../lib/sha256';
import { findDeviceByToken, resolveCodeForViewer, toSignedInViewer } from './helpers';
import { createDeviceExchangeToken, createDeviceSession, deleteDeviceSession } from './sessions';
import { randomToken, randomUserCode } from './tokens';

const MAX_CODE_ATTEMPTS = 8;

export const requestCode = codeFlowMutation({
  args: RequestDeviceCodeRequest.shape,
  returns: RequestDeviceCodeResult,
  handler: async (ctx, { deviceToken, deviceKind, deviceModel }): Promise<RequestDeviceCodeResult> => {
    const now = Date.now();
    const pending = await ctx.db
      .query('deviceCodes')
      .withIndex('by_status', (q) => q.eq('status', 'pending'))
      .take(MAX_PENDING_DEVICE_CODES);
    if (pending.length >= MAX_PENDING_DEVICE_CODES) {
      const oldest = await ctx.db.query('deviceCodes').withIndex('by_expires_at').first();
      if (oldest) await ctx.db.delete(oldest._id);
    }

    const device = deviceToken ? await findDeviceByToken(ctx, deviceToken) : null;
    const deviceId = device?._id;

    let userCode = '';
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      const candidate = randomUserCode();
      const collision = await ctx.db
        .query('deviceCodes')
        .withIndex('by_user_code', (q) => q.eq('userCode', candidate))
        .unique();
      if (!collision) {
        userCode = candidate;
        break;
      }
    }
    if (!userCode) throw new Error('Could not generate a unique device code.');

    const pollToken = randomToken(32);
    const pollTokenHash = await sha256(pollToken);
    const expiresAt = now + DEVICE_CODE_LIFETIME_MS;

    await ctx.db.insert('deviceCodes', {
      userCode,
      pollTokenHash,
      deviceId,
      deviceKind: deviceKind?.trim() || undefined,
      deviceModel: deviceModel?.trim() || undefined,
      status: 'pending',
      createdAt: now,
      expiresAt,
    });

    return {
      code: formatDeviceCode(userCode),
      pollToken,
      expiresAt,
      pollIntervalMs: DEVICE_CODE_POLL_INTERVAL_MS,
    };
  },
});

export const pollCode = codeFlowMutation({
  args: PollDeviceCodeRequest.shape,
  returns: PollDeviceCodeResult,
  handler: async (ctx, { pollToken }): Promise<PollDeviceCodeResult> => {
    const pollTokenHash = await sha256(pollToken);
    const record = await ctx.db
      .query('deviceCodes')
      .withIndex('by_poll_token_hash', (q) => q.eq('pollTokenHash', pollTokenHash))
      .unique();
    if (!record) return { status: 'invalid' };
    if (record.status === 'used') return { status: 'used' };

    const now = Date.now();
    if (record.lastPolledAt !== undefined) {
      const elapsed = now - record.lastPolledAt;
      if (elapsed < DEVICE_CODE_POLL_INTERVAL_MS) {
        return { status: 'slowDown', retryAfterMs: DEVICE_CODE_POLL_INTERVAL_MS - elapsed };
      }
    }

    await ctx.db.patch(record._id, { lastPolledAt: now });

    if (now >= record.expiresAt) return { status: 'expired' };
    if (record.status === 'pending') return { status: 'pending' };
    if (!record.approvedViewerId) return { status: 'invalid' };

    const user = await findUser(ctx, '_id', record.approvedViewerId);
    const viewer = user ? toSignedInViewer(user) : null;
    if (!viewer) {
      await ctx.db.patch(record._id, { status: 'used' });
      return { status: 'invalid' };
    }

    await ctx.db.patch(record._id, { status: 'used' });

    let deviceId: Id<'devices'>;
    let issuedDeviceToken: string | null = null;
    const existingDevice = record.deviceId ? await ctx.db.get(record.deviceId) : null;
    if (existingDevice) {
      deviceId = existingDevice._id;
      await ctx.db.patch(deviceId, { lastSeenAt: now });
    } else {
      const rawDeviceToken = randomToken(32);
      issuedDeviceToken = rawDeviceToken;
      deviceId = await ctx.db.insert('devices', {
        tokenHash: await sha256(rawDeviceToken),
        name: record.approvedDeviceName,
        kind: record.deviceKind,
        model: record.deviceModel,
        createdAt: now,
        lastSeenAt: now,
      });
    }

    const { sessionToken } = await createDeviceSession(ctx, viewer.id);
    const existingMembership = await ctx.db
      .query('deviceViewers')
      .withIndex('by_device_viewer', (q) => q.eq('deviceId', deviceId).eq('viewerId', viewer.id))
      .unique();
    if (existingMembership) {
      await deleteDeviceSession(ctx, existingMembership.sessionToken);
      await ctx.db.patch(existingMembership._id, { sessionToken, lastActiveAt: now });
    } else {
      await ctx.db.insert('deviceViewers', {
        deviceId,
        viewerId: viewer.id,
        sessionToken,
        addedAt: now,
        lastActiveAt: now,
      });
    }

    const oneTimeToken = await createDeviceExchangeToken(ctx, sessionToken);
    return {
      status: 'approved',
      deviceId,
      deviceToken: issuedDeviceToken,
      oneTimeToken,
      viewer,
    };
  },
});

export const lookupCode = viewerMutation({
  args: LookupDeviceCodeRequest.shape,
  returns: LookupDeviceCodeResult,
  handler: async (ctx, { code }): Promise<LookupDeviceCodeResult> => {
    const resolved = await resolveCodeForViewer(ctx, ctx.viewer.id, code, Date.now());
    if (!('ok' in resolved)) return { status: resolved.status };

    const { record } = resolved;
    const existingDevice = record.deviceId ? await ctx.db.get(record.deviceId) : null;
    const viewers: SignedInViewerDto[] = [];
    if (ctx.viewer.role === Role.enum.admin) {
      const all = (await everyUser(ctx)).sort((a, b) => a.createdAt - b.createdAt);
      for (const user of all) {
        const dto = toSignedInViewer(user);
        if (dto) viewers.push(dto);
      }
    } else {
      const self = await findUser(ctx, '_id', ctx.viewer.id);
      const dto = self ? toSignedInViewer(self) : null;
      if (dto) viewers.push(dto);
    }

    return {
      status: 'pending',
      code: formatDeviceCode(record.userCode),
      expiresAt: record.expiresAt,
      isFirstViewer: existingDevice === null,
      deviceName: existingDevice?.name ?? null,
      deviceKind: existingDevice?.kind ?? record.deviceKind ?? null,
      deviceModel: existingDevice?.model ?? record.deviceModel ?? null,
      viewers,
      defaultViewerId: ctx.viewer.id,
    };
  },
});

export const approveCode = viewerMutation({
  args: ApproveDeviceCodeRequest.shape,
  returns: ApproveDeviceCodeResult,
  handler: async (ctx, { code, viewerId, deviceName }): Promise<ApproveDeviceCodeResult> => {
    const parsedName = normalizeDeviceName(deviceName);
    if ('error' in parsedName) return parsedName;

    if (viewerId !== ctx.viewer.id && ctx.viewer.role !== Role.enum.admin) {
      return { error: 'forbidden' };
    }
    const targetUser = await findUser(ctx, '_id', viewerId);
    const target = targetUser ? toSignedInViewer(targetUser) : null;
    if (!target) return { error: 'viewerNotFound' };

    const now = Date.now();
    const resolved = await resolveCodeForViewer(ctx, ctx.viewer.id, code, now);
    if (!('ok' in resolved)) {
      return { error: resolved.status === 'used' ? 'alreadyUsed' : resolved.status };
    }

    await ctx.db.patch(resolved.record._id, {
      status: 'approved',
      approvedViewerId: target.id,
      approvedByUserId: ctx.viewer.id,
      approvedAt: now,
      approvedDeviceName: resolved.record.deviceId ? undefined : parsedName.value,
    });

    return { ok: true, viewerUsername: target.username };
  },
});
