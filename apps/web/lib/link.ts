import {
  DEVICE_CODE_LENGTH,
  DEVICE_NAME_MAX_LENGTH,
  formatDeviceCode,
  normalizeDeviceCode,
  type ApproveDeviceCodeError,
  type LookupDeviceCodeResult,
} from '@omnarr/contracts';

type PendingLookup = Extract<LookupDeviceCodeResult, { status: 'pending' }>;
type InactiveLookupStatus = Exclude<LookupDeviceCodeResult['status'], 'pending'>;

export function initialLinkCode(queryCode: unknown): string {
  if (typeof queryCode !== 'string') return '';
  const normalized = normalizeDeviceCode(queryCode);
  return normalized ? formatDeviceCode(normalized) : '';
}

export const isCompleteCode = (raw: string): boolean => normalizeDeviceCode(raw).length === DEVICE_CODE_LENGTH;

export const canPickViewer = (lookup: PendingLookup): boolean => lookup.viewers.length > 1;

export function selectedViewerFor(lookup: PendingLookup, current: string | undefined): string {
  if (current && lookup.viewers.some((viewer) => viewer.id === current)) return current;
  return lookup.defaultViewerId;
}

export function initialTvName(lookup: PendingLookup): string {
  return (lookup.deviceModel ?? '').slice(0, DEVICE_NAME_MAX_LENGTH);
}

const LOOKUP_MESSAGES: Record<InactiveLookupStatus, string> = {
  notFound: 'No TV is showing this code. Check it and try again.',
  expired: 'This code has expired. Enter the one the TV shows now.',
  used: 'This code was already used.',
  rateLimited: 'Too many tries. Wait a minute and try again.',
};

export const lookupStatusText = (status: InactiveLookupStatus): string => LOOKUP_MESSAGES[status];

const APPROVE_ERRORS: Record<ApproveDeviceCodeError, string> = {
  notFound: 'No TV is showing this code. Check it and try again.',
  expired: 'This code has expired. Enter the one the TV shows now.',
  alreadyUsed: 'This code was already used.',
  forbidden: 'Only an Admin can sign in a different Viewer.',
  viewerNotFound: 'That Viewer account no longer exists.',
  nameTooLong: `TV name must be at most ${DEVICE_NAME_MAX_LENGTH} characters.`,
  rateLimited: 'Too many tries. Wait a minute and try again.',
};

export const approveErrorText = (error: ApproveDeviceCodeError): string => APPROVE_ERRORS[error];
