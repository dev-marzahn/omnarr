import type { DeviceViewerDto, Role, SwitchDeviceViewerResult } from '@omnarr/contracts';

import { isUnauthorized } from './convexErrors';
import { isPlayerPath, isTvPath, PLAYER_HOME } from './shells';

export const TV_CODE_PATH = '/tv/code';
export const TV_WHO_PATH = '/tv/who';
export const TV_PIN_PATH = '/tv/pin';

export const DEVICE_TOKEN_KEY = 'omnarr_tv_device_token';
export const LAST_VIEWER_KEY = 'omnarr_tv_last_viewer_id';
export const LAUNCHED_SESSION_KEY = 'omnarr_tv_launched';

export type KeyValueStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type DeviceStore = {
  getToken(): string | null;
  setToken(token: string): void;
  forgetDevice(): void;
  getLastViewerId(): string | null;
  setLastViewerId(viewerId: string): void;
  clearLastViewerId(): void;
  isLaunched(): boolean;
  markLaunched(): void;
  resetLaunched(): void;
};

export function createDeviceStore(local: KeyValueStorage, session: KeyValueStorage): DeviceStore {
  return {
    getToken: () => local.getItem(DEVICE_TOKEN_KEY),
    setToken: (token) => local.setItem(DEVICE_TOKEN_KEY, token),
    forgetDevice: () => {
      local.removeItem(DEVICE_TOKEN_KEY);
      local.removeItem(LAST_VIEWER_KEY);
      session.removeItem(LAUNCHED_SESSION_KEY);
    },
    getLastViewerId: () => local.getItem(LAST_VIEWER_KEY),
    setLastViewerId: (viewerId) => local.setItem(LAST_VIEWER_KEY, viewerId),
    clearLastViewerId: () => local.removeItem(LAST_VIEWER_KEY),
    isLaunched: () => session.getItem(LAUNCHED_SESSION_KEY) === '1',
    markLaunched: () => session.setItem(LAUNCHED_SESSION_KEY, '1'),
    resetLaunched: () => session.removeItem(LAUNCHED_SESSION_KEY),
  };
}

export type TvLaunchInput = {
  hasDeviceToken: boolean;
  viewers: readonly DeviceViewerDto[];
  activeViewerId: string | null;
  launched: boolean;
  path: string;
};

export type TvLaunchDecision =
  | { action: 'stay' }
  | { action: 'navigate'; to: string; markLaunched?: boolean; rememberViewerId?: string }
  | { action: 'autoSwitch'; viewer: DeviceViewerDto };

function tvLaunchDecision(input: TvLaunchInput): TvLaunchDecision {
  if (!isPlayerPath(input.path) && !isTvPath(input.path)) {
    return { action: 'stay' };
  }

  const isTvAuthRoute = input.path === TV_CODE_PATH || input.path === TV_WHO_PATH || input.path === TV_PIN_PATH;

  if (!input.hasDeviceToken) {
    if (input.activeViewerId !== null) return { action: 'stay' };
    return input.path === TV_CODE_PATH ? { action: 'stay' } : { action: 'navigate', to: TV_CODE_PATH };
  }

  if (input.viewers.length === 0) {
    return input.path === TV_CODE_PATH ? { action: 'stay' } : { action: 'navigate', to: TV_CODE_PATH };
  }

  const activeOnDevice = input.activeViewerId !== null && input.viewers.some((viewer) => viewer.id === input.activeViewerId);

  if (input.launched && activeOnDevice) {
    return { action: 'stay' };
  }

  if (isTvAuthRoute) return { action: 'stay' };

  if (input.viewers.length === 1) {
    const only = input.viewers[0]!;
    if (only.hasPin) {
      return { action: 'navigate', to: `${TV_PIN_PATH}?viewerId=${encodeURIComponent(only.id)}` };
    }
    if (input.activeViewerId === only.id) {
      return { action: 'navigate', to: PLAYER_HOME, markLaunched: true, rememberViewerId: only.id };
    }
    return { action: 'autoSwitch', viewer: only };
  }

  return { action: 'navigate', to: TV_WHO_PATH };
}

function tvAutoSwitchRoute(viewerId: string, result: SwitchDeviceViewerResult): string {
  if ('ok' in result) return PLAYER_HOME;
  if (result.error === 'pinRequired' || result.error === 'locked') {
    return `${TV_PIN_PATH}?viewerId=${encodeURIComponent(viewerId)}`;
  }
  return TV_CODE_PATH;
}

export function tvSessionEndedTarget(role: Role | null, hasDeviceToken: boolean, currentPath: string): string | undefined {
  if (role !== null) return undefined;
  if (currentPath === TV_CODE_PATH || currentPath === TV_WHO_PATH || currentPath === TV_PIN_PATH) return undefined;
  return hasDeviceToken ? TV_WHO_PATH : TV_CODE_PATH;
}

export type TvLaunchDeps = {
  store: DeviceStore;
  getActiveViewerId: () => Promise<string | null>;
  listViewers: (deviceToken: string) => Promise<DeviceViewerDto[]>;
  switchViewer: (deviceToken: string, viewerId: string) => Promise<SwitchDeviceViewerResult>;
  exchangeSession: (oneTimeToken: string) => Promise<void>;
};

export async function resolveTvLaunch(path: string, role: Role | null, deps: TvLaunchDeps): Promise<string | undefined> {
  if (!isPlayerPath(path) && !isTvPath(path)) return undefined;
  try {
    return await deviceLaunchTarget(path, role, deps);
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    deps.store.forgetDevice();
    return path === TV_CODE_PATH ? undefined : TV_CODE_PATH;
  }
}

async function deviceLaunchTarget(path: string, role: Role | null, deps: TvLaunchDeps): Promise<string | undefined> {
  const deviceToken = deps.store.getToken();

  if (deps.store.isLaunched() && role !== null && !isTvPath(path)) return undefined;

  const activeViewerId = role !== null ? await deps.getActiveViewerId() : null;

  const viewers = deviceToken ? await deps.listViewers(deviceToken) : [];
  if (deviceToken && viewers.length === 0) deps.store.forgetDevice();

  const decision = tvLaunchDecision({
    hasDeviceToken: deviceToken !== null,
    viewers,
    activeViewerId,
    launched: deps.store.isLaunched(),
    path,
  });

  if (decision.action === 'stay') return undefined;
  if (decision.action === 'navigate') {
    if (decision.rememberViewerId) deps.store.setLastViewerId(decision.rememberViewerId);
    if (decision.markLaunched) deps.store.markLaunched();
    return decision.to === path ? undefined : decision.to;
  }

  const switched = await deps.switchViewer(deviceToken!, decision.viewer.id);
  if ('ok' in switched) {
    await deps.exchangeSession(switched.oneTimeToken);
    deps.store.setLastViewerId(switched.viewer.id);
    deps.store.markLaunched();
  }
  const destination = tvAutoSwitchRoute(decision.viewer.id, switched);
  return destination === path ? undefined : destination;
}
