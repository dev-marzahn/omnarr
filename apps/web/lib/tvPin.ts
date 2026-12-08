import type { ClearPinResult, DeviceViewerDto, SetPinResult, SwitchDeviceViewerResult } from '@omnarr/contracts';
import { PIN_LENGTH } from '@omnarr/contracts';

import type { FocusZone } from './focus';
import { PLAYER_HOME } from './shells';
import { TV_WHO_PATH } from './tvLaunch';

export type PinKey = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '0' | 'delete' | 'clear';

export const PIN_ARRIVAL_KEY: PinKey = '5';

export function pinKeypadZones(options: { disabled: boolean; showClearButton: boolean }): FocusZone[] {
  const zones: FocusZone[] = [
    {
      id: 'keypad',
      orientation: 'grid',
      columns: 3,
      items: [
        { id: '1', disabled: options.disabled },
        { id: '2', disabled: options.disabled },
        { id: '3', disabled: options.disabled },
        { id: '4', disabled: options.disabled },
        { id: '5', disabled: options.disabled },
        { id: '6', disabled: options.disabled },
        { id: '7', disabled: options.disabled },
        { id: '8', disabled: options.disabled },
        { id: '9', disabled: options.disabled },
        { id: 'empty', disabled: true },
        { id: '0', disabled: options.disabled },
        { id: 'delete', disabled: options.disabled },
      ],
    },
  ];
  if (options.showClearButton) {
    zones.push({
      id: 'clear',
      orientation: 'horizontal',
      items: [{ id: 'clear', disabled: options.disabled }],
    });
  }
  return zones;
}

export function pinDigitFromKey(key: string): string | null {
  return key.length === 1 && key >= '0' && key <= '9' ? key : null;
}

export function appendPinDigit(digits: string, digit: string): string {
  if (digits.length >= PIN_LENGTH || !/^\d$/.test(digit)) return digits;
  return digits + digit;
}

export function deletePinDigit(digits: string): string {
  return digits.slice(0, -1);
}

export function pinLockoutText(lockedUntil: number, now: number): string {
  const remainingMs = Math.max(0, lockedUntil - now);
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  return minutes === 1 ? 'Too many tries. Try again in 1 minute.' : `Too many tries. Try again in ${minutes} minutes.`;
}

export function backFromPinRoute(options: { isManageMode: boolean; viewerId: string; returnTo: string }): string {
  if (options.isManageMode) return options.returnTo;
  return options.viewerId ? `${TV_WHO_PATH}?focus=viewer:${encodeURIComponent(options.viewerId)}` : TV_WHO_PATH;
}

export type UnlockPinOutcome = { kind: 'navigate'; to: string } | { kind: 'wrongPin'; message: string } | { kind: 'locked'; lockedUntil: number };

export async function unlockPinFlow(
  viewer: Pick<DeviceViewerDto, 'id' | 'username'> | null,
  pin: string,
  deps: { switchViewer: (viewerId: string, pin: string) => Promise<SwitchDeviceViewerResult> },
): Promise<UnlockPinOutcome> {
  if (!viewer) return { kind: 'navigate', to: TV_WHO_PATH };
  const result = await deps.switchViewer(viewer.id, pin);
  if ('ok' in result) return { kind: 'navigate', to: PLAYER_HOME };
  if (result.error === 'wrongPin' || result.error === 'pinRequired') {
    return { kind: 'wrongPin', message: 'Wrong PIN.' };
  }
  if (result.error === 'locked') {
    return { kind: 'locked', lockedUntil: result.lockedUntil };
  }
  if (result.error === 'signedOut') {
    return { kind: 'navigate', to: `${TV_WHO_PATH}?signedOut=${encodeURIComponent(viewer.username)}&focus=first` };
  }
  return { kind: 'navigate', to: `${TV_WHO_PATH}?signedOut=${encodeURIComponent(viewer.username)}&reason=remote&focus=first` };
}

export type PinManageStep = 'current' | 'clearCurrent' | 'new' | 'confirm';

export type PinManageState = {
  step: PinManageStep;
  hasExistingPin: boolean;
  currentPin: string | null;
  newPin: string | null;
  error: string | null;
};

export function createPinManageState(hasExistingPin: boolean): PinManageState {
  return {
    step: hasExistingPin ? 'current' : 'new',
    hasExistingPin,
    currentPin: null,
    newPin: null,
    error: null,
  };
}

export function pinManageHeading(state: PinManageState): { heading: string; prompt: string; showClearButton: boolean } {
  if (state.step === 'current') return { heading: 'TV PIN', prompt: 'Enter your PIN', showClearButton: true };
  if (state.step === 'clearCurrent') return { heading: 'Clear PIN', prompt: 'Enter your PIN', showClearButton: false };
  if (state.step === 'new') return { heading: 'New PIN', prompt: 'Enter your PIN', showClearButton: false };
  return { heading: 'New PIN', prompt: 'Enter it again', showClearButton: false };
}

export type PinManageCompletion =
  | { action: 'advance'; state: PinManageState }
  | { action: 'submitSet'; pin: string; currentPin?: string }
  | { action: 'submitClear'; currentPin: string }
  | { action: 'mismatch'; state: PinManageState };

export function completePinManageEntry(state: PinManageState, pin: string): PinManageCompletion {
  if (state.step === 'current') {
    return {
      action: 'advance',
      state: { ...state, step: 'new', currentPin: pin, error: null },
    };
  }
  if (state.step === 'clearCurrent') {
    return { action: 'submitClear', currentPin: pin };
  }
  if (state.step === 'new') {
    return {
      action: 'advance',
      state: { ...state, step: 'confirm', newPin: pin, error: null },
    };
  }
  if (state.newPin !== pin) {
    return {
      action: 'mismatch',
      state: { ...state, step: 'new', newPin: null, error: "PINs don't match." },
    };
  }
  return {
    action: 'submitSet',
    pin,
    currentPin: state.currentPin ?? undefined,
  };
}

export type ManagePinOutcome =
  | { kind: 'state'; state: PinManageState; message: string | null }
  | { kind: 'locked'; lockedUntil: number }
  | { kind: 'navigate'; to: string };

export async function managePinFlow(
  state: PinManageState,
  pin: string,
  options: { username: string; returnTo: string },
  deps: {
    setPin: (args: { pin: string; currentPin?: string }) => Promise<SetPinResult>;
    clearPin: (args: { currentPin?: string }) => Promise<ClearPinResult>;
  },
): Promise<ManagePinOutcome> {
  const completed = completePinManageEntry(state, pin);
  if (completed.action === 'advance') {
    return { kind: 'state', state: completed.state, message: null };
  }
  if (completed.action === 'mismatch') {
    return { kind: 'state', state: completed.state, message: completed.state.error };
  }

  const result =
    completed.action === 'submitSet'
      ? await deps.setPin({ pin: completed.pin, currentPin: completed.currentPin })
      : await deps.clearPin({ currentPin: completed.currentPin });

  if ('ok' in result) {
    return { kind: 'navigate', to: options.returnTo };
  }
  if (result.error === 'locked') {
    return { kind: 'locked', lockedUntil: result.lockedUntil };
  }
  if (result.error === 'signedOut') {
    return { kind: 'navigate', to: `${TV_WHO_PATH}?signedOut=${encodeURIComponent(options.username)}&focus=first` };
  }
  if (result.error === 'invalidPin') {
    return {
      kind: 'state',
      state: { ...state, step: 'new', newPin: null, error: 'PIN must be 4 digits.' },
      message: 'PIN must be 4 digits.',
    };
  }
  const retryStep = completed.action === 'submitClear' ? 'clearCurrent' : 'current';
  return {
    kind: 'state',
    state: { ...state, step: retryStep, currentPin: null, newPin: null, error: 'Wrong PIN.' },
    message: 'Wrong PIN.',
  };
}
