import { z } from 'zod';

import { Role } from './viewers.ts';

export const DEVICE_CODE_LENGTH = 8;
export const DEVICE_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const DEVICE_CODE_LIFETIME_MS = 10 * 60 * 1000;
export const DEVICE_CODE_POLL_INTERVAL_MS = 5 * 1000;
export const DEVICE_SESSION_LIFETIME_MS = 100 * 365 * 24 * 60 * 60 * 1000;
export const DEVICE_OTT_LIFETIME_MS = 3 * 60 * 1000;
export const DEVICE_NAME_MAX_LENGTH = 40;
export const DEVICE_KIND_MAX_LENGTH = 40;
export const DEVICE_MODEL_MAX_LENGTH = 80;
export const DEVICE_TOKEN_MAX_LENGTH = 256;
export const MAX_PENDING_DEVICE_CODES = 500;
export const MAX_LISTED_DEVICES = 200;
export const PIN_LENGTH = 4;
export const PIN_LOCKOUT_ATTEMPTS = 5;
export const PIN_SIGN_OUT_ATTEMPTS = 10;
export const PIN_LOCKOUT_MS = 5 * 60 * 1000;
export const CODE_LOOKUP_MAX_FAILURES = 5;
export const CODE_LOOKUP_WINDOW_MS = 60 * 1000;

export const normalizeDeviceCode = (raw: string): string => raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

export function formatDeviceCode(raw: string): string {
  const code = normalizeDeviceCode(raw);
  const split = Math.floor(code.length / 2);
  return split > 0 && code.length >= 6 ? `${code.slice(0, split)}-${code.slice(split)}` : code;
}

export const pinRefusal = (pin: string): 'invalidPin' | null => (/^\d{4}$/.test(pin) ? null : 'invalidPin');

export function normalizeDeviceName(raw: string | undefined): { ok: true; value: string | undefined } | { error: 'nameTooLong' } {
  if (raw === undefined) return { ok: true, value: undefined };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (trimmed.length > DEVICE_NAME_MAX_LENGTH) return { error: 'nameTooLong' };
  return { ok: true, value: trimmed };
}

export function deviceDisplayName(device: { name: string | null; kind: string | null; model: string | null }): string {
  if (device.name) return device.name;
  const parts = [device.kind, device.model].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : 'TV';
}

export const DeviceCall = z.object({ deviceToken: z.string().max(DEVICE_TOKEN_MAX_LENGTH) });
export type DeviceCall = z.infer<typeof DeviceCall>;

export const DeviceCodeStatus = z.enum(['pending', 'approved', 'used']);
export type DeviceCodeStatus = z.infer<typeof DeviceCodeStatus>;

export const RequestDeviceCodeRequest = z.object({
  deviceToken: z.string().max(DEVICE_TOKEN_MAX_LENGTH).optional(),
  deviceKind: z.string().max(DEVICE_KIND_MAX_LENGTH).optional(),
  deviceModel: z.string().max(DEVICE_MODEL_MAX_LENGTH).optional(),
});
export type RequestDeviceCodeRequest = z.infer<typeof RequestDeviceCodeRequest>;

export const RequestDeviceCodeResult = z
  .object({
    code: z.string(),
    pollToken: z.string(),
    expiresAt: z.number(),
    pollIntervalMs: z.number(),
  })
  .strict();
export type RequestDeviceCodeResult = z.infer<typeof RequestDeviceCodeResult>;

export const PollDeviceCodeRequest = z.object({ pollToken: z.string().max(DEVICE_TOKEN_MAX_LENGTH) });
export type PollDeviceCodeRequest = z.infer<typeof PollDeviceCodeRequest>;

export const SignedInViewerDto = z
  .object({
    id: z.string(),
    username: z.string(),
    role: Role,
  })
  .strict();
export type SignedInViewerDto = z.infer<typeof SignedInViewerDto>;

export const PollDeviceCodeResult = z.union([
  z.object({ status: z.literal('pending') }).strict(),
  z.object({ status: z.literal('slowDown'), retryAfterMs: z.number() }).strict(),
  z.object({ status: z.literal('expired') }).strict(),
  z.object({ status: z.literal('used') }).strict(),
  z.object({ status: z.literal('invalid') }).strict(),
  z
    .object({
      status: z.literal('approved'),
      deviceId: z.string(),
      deviceToken: z.string().nullable(),
      oneTimeToken: z.string(),
      viewer: SignedInViewerDto,
    })
    .strict(),
]);
export type PollDeviceCodeResult = z.infer<typeof PollDeviceCodeResult>;

export const LookupDeviceCodeRequest = z.object({ code: z.string() });
export type LookupDeviceCodeRequest = z.infer<typeof LookupDeviceCodeRequest>;

export const LookupDeviceCodeResult = z.union([
  z
    .object({
      status: z.literal('pending'),
      code: z.string(),
      expiresAt: z.number(),
      isFirstViewer: z.boolean(),
      deviceName: z.string().nullable(),
      deviceKind: z.string().nullable(),
      deviceModel: z.string().nullable(),
      viewers: z.array(SignedInViewerDto),
      defaultViewerId: z.string(),
    })
    .strict(),
  z.object({ status: z.literal('expired') }).strict(),
  z.object({ status: z.literal('used') }).strict(),
  z.object({ status: z.literal('notFound') }).strict(),
  z.object({ status: z.literal('rateLimited') }).strict(),
]);
export type LookupDeviceCodeResult = z.infer<typeof LookupDeviceCodeResult>;

export const ApproveDeviceCodeRequest = z.object({
  code: z.string(),
  viewerId: z.string(),
  deviceName: z.string().optional(),
});
export type ApproveDeviceCodeRequest = z.infer<typeof ApproveDeviceCodeRequest>;

export const ApproveDeviceCodeError = z.enum(['notFound', 'expired', 'alreadyUsed', 'forbidden', 'viewerNotFound', 'nameTooLong', 'rateLimited']);
export type ApproveDeviceCodeError = z.infer<typeof ApproveDeviceCodeError>;

export const ApproveDeviceCodeResult = z.union([
  z.object({ ok: z.literal(true), viewerUsername: z.string() }).strict(),
  z.object({ error: ApproveDeviceCodeError }).strict(),
]);
export type ApproveDeviceCodeResult = z.infer<typeof ApproveDeviceCodeResult>;

export const DeviceViewerDto = z
  .object({
    id: z.string(),
    username: z.string(),
    hasPin: z.boolean(),
    lockedUntil: z.number().nullable(),
  })
  .strict();
export type DeviceViewerDto = z.infer<typeof DeviceViewerDto>;

export const DeviceViewerList = z.array(DeviceViewerDto);
export type DeviceViewerList = z.infer<typeof DeviceViewerList>;

export const SwitchDeviceViewerRequest = z.object({
  viewerId: z.string(),
  pin: z.string().optional(),
});
export type SwitchDeviceViewerRequest = z.infer<typeof SwitchDeviceViewerRequest>;

export const PinChallengeFailure = z.union([
  z.object({ error: z.literal('wrongPin'), attemptsRemaining: z.number() }).strict(),
  z.object({ error: z.literal('locked'), lockedUntil: z.number() }).strict(),
  z.object({ error: z.literal('signedOut') }).strict(),
]);
export type PinChallengeFailure = z.infer<typeof PinChallengeFailure>;

export const SwitchDeviceViewerResult = z.union([
  z
    .object({
      ok: z.literal(true),
      oneTimeToken: z.string(),
      viewer: SignedInViewerDto,
    })
    .strict(),
  z.object({ error: z.literal('notOnDevice') }).strict(),
  z.object({ error: z.literal('sessionEnded') }).strict(),
  z.object({ error: z.literal('pinRequired') }).strict(),
  PinChallengeFailure,
]);
export type SwitchDeviceViewerResult = z.infer<typeof SwitchDeviceViewerResult>;

export const RemoveDeviceViewerRequest = z.object({ viewerId: z.string() });
export type RemoveDeviceViewerRequest = z.infer<typeof RemoveDeviceViewerRequest>;

export const RemoveDeviceViewerResult = z.union([z.object({ ok: z.literal(true) }).strict(), z.object({ error: z.literal('notOnDevice') }).strict()]);
export type RemoveDeviceViewerResult = z.infer<typeof RemoveDeviceViewerResult>;

export const SignOutAllResult = z.object({ ok: z.literal(true) }).strict();
export type SignOutAllResult = z.infer<typeof SignOutAllResult>;

export const PinStatusDto = z.object({ hasPin: z.boolean() }).strict();
export type PinStatusDto = z.infer<typeof PinStatusDto>;

export const SetPinRequest = z.object({
  pin: z.string(),
  currentPin: z.string().optional(),
});
export type SetPinRequest = z.infer<typeof SetPinRequest>;

export const SetPinResult = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ error: z.enum(['invalidPin', 'currentPinRequired']) }).strict(),
  PinChallengeFailure,
]);
export type SetPinResult = z.infer<typeof SetPinResult>;

export const ClearPinRequest = z.object({ currentPin: z.string().optional() });
export type ClearPinRequest = z.infer<typeof ClearPinRequest>;

export const ClearPinResult = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ error: z.literal('currentPinRequired') }).strict(),
  PinChallengeFailure,
]);
export type ClearPinResult = z.infer<typeof ClearPinResult>;

export const AdminClearPinRequest = z.object({ viewerId: z.string() });
export type AdminClearPinRequest = z.infer<typeof AdminClearPinRequest>;

export const AdminClearPinResult = z.union([z.object({ ok: z.literal(true) }).strict(), z.object({ error: z.enum(['notFound', 'notAViewer']) }).strict()]);
export type AdminClearPinResult = z.infer<typeof AdminClearPinResult>;

export const DeviceSummaryDto = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    kind: z.string().nullable(),
    model: z.string().nullable(),
    displayName: z.string(),
    createdAt: z.number(),
    lastSeenAt: z.number(),
    viewers: z.array(z.object({ id: z.string(), username: z.string() }).strict()),
  })
  .strict();
export type DeviceSummaryDto = z.infer<typeof DeviceSummaryDto>;

export const DeviceList = z.array(DeviceSummaryDto);
export type DeviceList = z.infer<typeof DeviceList>;

export const DeviceListResult = z
  .object({
    devices: DeviceList,
    truncated: z.boolean(),
  })
  .strict();
export type DeviceListResult = z.infer<typeof DeviceListResult>;

export const RevokeDeviceRequest = z.object({
  deviceId: z.string(),
  viewerId: z.string().optional(),
});
export type RevokeDeviceRequest = z.infer<typeof RevokeDeviceRequest>;

export const RevokeDeviceResult = z.union([z.object({ ok: z.literal(true) }).strict(), z.object({ error: z.enum(['notFound', 'forbidden']) }).strict()]);
export type RevokeDeviceResult = z.infer<typeof RevokeDeviceResult>;
