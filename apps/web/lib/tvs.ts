import { MAX_LISTED_DEVICES, type DeviceSummaryDto, type RevokeDeviceRequest, type RevokeDeviceResult } from '@omnarr/contracts';

const RECENT_TVS_NOTE = `Showing the most recent ${MAX_LISTED_DEVICES} TVs.`;

export const TVS_COPY = {
  title: 'Your TVs',
  intro: 'TVs where you are signed in. Browser sessions are not listed here.',
  empty: {
    title: 'No TVs signed in',
    description: "TVs you sign in on with a code appear here. Browser sessions aren't listed.",
  },
  truncated: RECENT_TVS_NOTE,
  truncatedEmpty: `${RECENT_TVS_NOTE} None of them are signed in to your account.`,
  loadError: "Your TVs couldn't be loaded.",
  devicesLoadError: "Signed-in TVs couldn't be loaded.",
  signOutLabel: 'Sign out',
  alreadySignedOut: 'That TV is already signed out.',
  forbidden: "You don't have permission to sign out that TV.",
  failed: "That didn't go through. Try again.",
} as const;

export type TvSubject = 'self' | { username: string };

export type TvsPageState =
  | { kind: 'error'; message: string }
  | { kind: 'loading' }
  | { kind: 'empty' }
  | { kind: 'truncatedEmpty' }
  | { kind: 'ready'; devices: DeviceSummaryDto[]; viewerId: string; truncated: boolean };

export const tvsForViewer = (devices: readonly DeviceSummaryDto[], viewerId: string): DeviceSummaryDto[] =>
  devices.filter((device) => device.viewers.some((viewer) => viewer.id === viewerId));

export function tvsPageState(input: {
  error: Error | null;
  loading: boolean;
  viewerId: string | undefined;
  devices: readonly DeviceSummaryDto[];
  truncated: boolean;
}): TvsPageState {
  if (input.error) return { kind: 'error', message: input.error.message };
  if (input.loading || !input.viewerId) return { kind: 'loading' };
  const own = tvsForViewer(input.devices, input.viewerId);
  if (own.length === 0) return input.truncated ? { kind: 'truncatedEmpty' } : { kind: 'empty' };
  return { kind: 'ready', devices: own, viewerId: input.viewerId, truncated: input.truncated };
}

export function tvTimestamps(
  device: Pick<DeviceSummaryDto, 'createdAt' | 'lastSeenAt'>,
  formatAdded: (date: Date) => string,
  formatLastUsed: (date: Date) => string,
): string {
  return `Added ${formatAdded(new Date(device.createdAt))} · Last used ${formatLastUsed(new Date(device.lastSeenAt))}`;
}

export function signOutTvConfirm(device: Pick<DeviceSummaryDto, 'displayName'>, subject: TvSubject) {
  if (subject === 'self') {
    return {
      title: `Sign out of ${device.displayName}?`,
      description: "You'll need to enter a new code from this TV to sign in on it again.",
      confirm: TVS_COPY.signOutLabel,
    };
  }
  return {
    title: `Sign ${subject.username} out of ${device.displayName}?`,
    description: "They'll be signed out of this TV within seconds and need a new code to sign in again.",
    confirm: TVS_COPY.signOutLabel,
  };
}

export type SignOutTvOutcome = { ok: true } | { notice: { title: string; color: 'warning' | 'error'; icon: string } };

export type RevokeDeviceFn = (args: RevokeDeviceRequest) => Promise<RevokeDeviceResult>;

export async function signOutTv(revoke: RevokeDeviceFn, args: { deviceId: string; viewerId: string }): Promise<SignOutTvOutcome> {
  try {
    const result = await revoke(args);
    if ('ok' in result) return { ok: true };
    if (result.error === 'notFound') {
      return { notice: { title: TVS_COPY.alreadySignedOut, color: 'warning', icon: 'i-lucide-tv' } };
    }
    return { notice: { title: TVS_COPY.forbidden, color: 'error', icon: 'i-lucide-triangle-alert' } };
  } catch {
    return { notice: { title: TVS_COPY.failed, color: 'error', icon: 'i-lucide-triangle-alert' } };
  }
}
