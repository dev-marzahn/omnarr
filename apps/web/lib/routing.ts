import type { Role, SetupState } from '@omnarr/contracts';

import { FRAME_PATH, SETUP_ORDER } from './firstRun';
import type { LastViewer } from './lastViewer';
import { ADMIN_HOME, isLinkPath, isPlayerPath, isSetupPath, isTvPath, isTvsPath, PLAYER_HOME, SIGN_IN_PATH } from './shells';
import { TV_CODE_PATH } from './tvLaunch';
import { ON_THIS_PHONE } from './viewerRoutes';

export const offlineStartPage = ({ signedOut }: LastViewer): string => (signedOut ? SIGN_IN_PATH : ON_THIS_PHONE);

export function offlineRouteFor(lastViewer: LastViewer, path: string): string | undefined {
  const mayStay = lastViewer.signedOut === (path === SIGN_IN_PATH);
  return mayStay ? undefined : offlineStartPage(lastViewer);
}

export type RouteOptions = {
  tv?: boolean;
  hasDeviceToken?: boolean;
};

export function routeFor(state: SetupState, role: Role | null, path: string, fullPath: string, options?: RouteOptions): string | undefined {
  if (!state.adminExists) return path === FRAME_PATH.account ? undefined : FRAME_PATH.account;
  if (!role) {
    if (options?.tv) {
      if (isTvPath(path)) return undefined;
      if (options.hasDeviceToken && isPlayerPath(path)) return undefined;
      return TV_CODE_PATH;
    }
    if (path === SIGN_IN_PATH) return undefined;
    return isLinkPath(path) ? `${SIGN_IN_PATH}?next=${encodeURIComponent(fullPath)}` : SIGN_IN_PATH;
  }
  if (role === 'viewer') return isPlayerPath(path) || isLinkPath(path) || isTvsPath(path) || isTvPath(path) ? undefined : PLAYER_HOME;
  const step = state.step ?? 'done';
  if (step === 'done') return isSetupPath(path) || path === SIGN_IN_PATH ? ADMIN_HOME : undefined;
  const asked = SETUP_ORDER.findIndex((candidate) => FRAME_PATH[candidate] === path);
  return asked > 0 && asked <= SETUP_ORDER.indexOf(step) ? undefined : FRAME_PATH[step];
}
