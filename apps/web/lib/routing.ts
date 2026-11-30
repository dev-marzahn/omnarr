import type { Role, SetupState } from '@omnarr/contracts';

import { FRAME_PATH, SETUP_ORDER } from './firstRun';
import { ADMIN_HOME, isPlayerPath, isSetupPath, PLAYER_HOME, SIGN_IN_PATH } from './shells';

export function routeFor(state: SetupState, role: Role | null, path: string): string | undefined {
  if (!state.adminExists) return path === FRAME_PATH.account ? undefined : FRAME_PATH.account;
  if (!role) return path === SIGN_IN_PATH ? undefined : SIGN_IN_PATH;
  if (role === 'viewer') return isPlayerPath(path) ? undefined : PLAYER_HOME;
  const step = state.step ?? 'done';
  if (step === 'done') return isSetupPath(path) || path === SIGN_IN_PATH ? ADMIN_HOME : undefined;
  const asked = SETUP_ORDER.findIndex((candidate) => FRAME_PATH[candidate] === path);
  return asked > 0 && asked <= SETUP_ORDER.indexOf(step) ? undefined : FRAME_PATH[step];
}
