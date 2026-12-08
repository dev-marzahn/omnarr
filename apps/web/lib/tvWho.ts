import type { DeviceViewerDto, RemoveDeviceViewerResult, SwitchDeviceViewerResult } from '@omnarr/contracts';

import type { FocusZone } from './focus';
import { PLAYER_HOME } from './shells';
import { TV_PIN_PATH } from './tvLaunch';

export const ADD_VIEWER_ITEM_ID = '__add__';
export const MANAGE_ITEM_ID = '__manage__';

export function viewerInitial(username: string): string {
  const trimmed = username.trim();
  return trimmed ? trimmed[0]!.toUpperCase() : '?';
}

export function signedOutToastText(username: string, reason: 'wrongPin' | 'remote'): string {
  return reason === 'wrongPin' ? `${username} was signed out of this TV. Add them again with a code.` : `${username} was signed out of this TV.`;
}

export function pickerZones(viewers: readonly DeviceViewerDto[]): FocusZone[] {
  return [
    {
      id: 'tiles',
      orientation: 'horizontal',
      items: [...viewers.map((viewer) => ({ id: viewer.id })), { id: ADD_VIEWER_ITEM_ID }, { id: MANAGE_ITEM_ID }],
    },
  ];
}

export function manageZones(viewers: readonly DeviceViewerDto[]): FocusZone[] {
  return [
    { id: 'done', orientation: 'horizontal', items: [{ id: 'done' }] },
    { id: 'tiles', orientation: 'horizontal', items: viewers.map((viewer) => ({ id: viewer.id })) },
  ];
}

export function pickerArrivalItemId(viewers: readonly DeviceViewerDto[], options: { focusParam?: string; lastViewerId?: string | null }): string {
  if (options.focusParam === 'add') return ADD_VIEWER_ITEM_ID;
  if (options.focusParam === 'manage') return MANAGE_ITEM_ID;
  if (options.focusParam === 'first' && viewers.length > 0) return viewers[0]!.id;
  if (options.focusParam?.startsWith('viewer:')) {
    const targetId = options.focusParam.slice('viewer:'.length);
    if (viewers.some((viewer) => viewer.id === targetId)) return targetId;
  }
  if (options.lastViewerId && viewers.some((viewer) => viewer.id === options.lastViewerId)) {
    return options.lastViewerId;
  }
  return viewers.length > 0 ? viewers[0]!.id : ADD_VIEWER_ITEM_ID;
}

export function diffRemovedViewers(
  previous: readonly DeviceViewerDto[],
  next: readonly DeviceViewerDto[],
  locallyRemovedIds: ReadonlySet<string>,
): DeviceViewerDto[] {
  const nextIds = new Set(next.map((viewer) => viewer.id));
  return previous.filter((viewer) => !nextIds.has(viewer.id) && !locallyRemovedIds.has(viewer.id));
}

export type SelectViewerOutcome = { kind: 'navigate'; to: string; replace: boolean } | { kind: 'toast'; message: string };

export async function selectViewerFlow(
  viewer: DeviceViewerDto,
  deps: {
    switchViewer: (viewerId: string) => Promise<SwitchDeviceViewerResult>;
    now?: () => number;
  },
): Promise<SelectViewerOutcome> {
  const now = deps.now ?? Date.now;
  if (viewer.hasPin || (viewer.lockedUntil !== null && viewer.lockedUntil > now())) {
    return { kind: 'navigate', to: `${TV_PIN_PATH}?viewerId=${encodeURIComponent(viewer.id)}`, replace: false };
  }
  const result = await deps.switchViewer(viewer.id);
  if ('ok' in result) {
    return { kind: 'navigate', to: PLAYER_HOME, replace: true };
  }
  if (result.error === 'pinRequired' || result.error === 'locked') {
    return { kind: 'navigate', to: `${TV_PIN_PATH}?viewerId=${encodeURIComponent(viewer.id)}`, replace: false };
  }
  return { kind: 'toast', message: signedOutToastText(viewer.username, 'remote') };
}

export type RemoveViewerOutcome = { kind: 'toCode' } | { kind: 'stayManage'; focusViewerId: string; toast?: string };

export async function removeViewerFlow(
  target: DeviceViewerDto,
  allViewers: readonly DeviceViewerDto[],
  deps: { removeViewer: (viewerId: string) => Promise<RemoveDeviceViewerResult> },
): Promise<RemoveViewerOutcome> {
  const result = await deps.removeViewer(target.id);
  const remaining = allViewers.filter((viewer) => viewer.id !== target.id);
  if (remaining.length === 0) {
    return { kind: 'toCode' };
  }
  if ('error' in result) {
    return {
      kind: 'stayManage',
      focusViewerId: remaining[0]!.id,
      toast: signedOutToastText(target.username, 'remote'),
    };
  }
  return { kind: 'stayManage', focusViewerId: remaining[0]!.id };
}
