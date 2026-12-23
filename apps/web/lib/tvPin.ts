import type { ClearPinResult, DeviceViewerDto, PinStatusDto, SetPinResult, SwitchDeviceViewerResult } from '@omnarr/contracts';
import { PIN_LENGTH } from '@omnarr/contracts';
import { computed, onScopeDispose, ref, watch } from 'vue';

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

export type UnlockPinDeps = { switchViewer: (viewerId: string, pin: string) => Promise<SwitchDeviceViewerResult> };

export async function unlockPinFlow(viewer: Pick<DeviceViewerDto, 'id' | 'username'> | null, pin: string, deps: UnlockPinDeps): Promise<UnlockPinOutcome> {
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

export function pinManageHeading(state: PinManageState | undefined): { heading: string; prompt: string | null; showClearButton: boolean } {
  if (!state) return { heading: 'TV PIN', prompt: null, showClearButton: false };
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

export type ManagePinOptions = { username: string; returnTo: string };

export type ManagePinDeps = {
  setPin: (args: { pin: string; currentPin?: string }) => Promise<SetPinResult>;
  clearPin: (args: { currentPin?: string }) => Promise<ClearPinResult>;
};

export async function managePinFlow(state: PinManageState, pin: string, options: ManagePinOptions, deps: ManagePinDeps): Promise<ManagePinOutcome> {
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

const LOCKOUT_TICK_MS = 15_000;

export type SubmitPin = (pin: string) => Promise<UnlockPinOutcome | ManagePinOutcome>;

export function pinEntry(submitPin: () => SubmitPin | undefined, leave: (to: string) => void) {
  const digits = ref('');
  const errorMessage = ref<string | null>(null);
  const lockedUntil = ref(0);
  const submitting = ref(false);
  const now = ref(Date.now());

  const isLocked = computed(() => lockedUntil.value > now.value);
  const disabled = computed(() => submitting.value || isLocked.value || submitPin() === undefined);
  const message = computed(() => (isLocked.value ? pinLockoutText(lockedUntil.value, now.value) : errorMessage.value));

  const ticking = setInterval(() => (now.value = Date.now()), LOCKOUT_TICK_MS);
  onScopeDispose(() => clearInterval(ticking));

  function lock(until: number) {
    lockedUntil.value = until;
    errorMessage.value = null;
  }

  async function press(digit: string) {
    const submit = submitPin();
    if (disabled.value || !submit) return;
    errorMessage.value = null;
    digits.value = appendPinDigit(digits.value, digit);
    if (digits.value.length < PIN_LENGTH) return;
    submitting.value = true;
    try {
      const outcome = await submit(digits.value);
      digits.value = '';
      if (outcome.kind === 'navigate') leave(outcome.to);
      else if (outcome.kind === 'locked') lock(outcome.lockedUntil);
      else errorMessage.value = outcome.message;
    } finally {
      submitting.value = false;
    }
  }

  function erase() {
    if (!disabled.value) digits.value = deletePinDigit(digits.value);
  }

  function restart() {
    digits.value = '';
    errorMessage.value = null;
  }

  return { digits, message, disabled, press, erase, restart, lock };
}

export function pinUnlock(viewers: () => DeviceViewerDto[] | undefined, viewerId: () => string, deps: UnlockPinDeps) {
  const viewer = computed(() => viewers()?.find((candidate) => candidate.id === viewerId()) ?? null);

  const submitPin = computed<SubmitPin | undefined>(() => {
    if (!viewers()) return undefined;
    return (pin) => unlockPinFlow(viewer.value, pin, deps);
  });

  return { viewer, submitPin };
}

export function pinManagement(status: () => PinStatusDto | undefined, options: () => ManagePinOptions, deps: ManagePinDeps) {
  const state = ref<PinManageState>();

  watch(
    status,
    (known) => {
      if (known) state.value ??= createPinManageState(known.hasPin);
    },
    { immediate: true },
  );

  const submitPin = computed<SubmitPin | undefined>(() => {
    const current = state.value;
    if (!current) return undefined;
    return async (pin) => {
      const outcome = await managePinFlow(current, pin, options(), deps);
      if (outcome.kind === 'state') state.value = outcome.state;
      return outcome;
    };
  });

  function askToClear() {
    if (state.value) state.value = { ...state.value, step: 'clearCurrent', currentPin: null, newPin: null };
  }

  return { header: computed(() => pinManageHeading(state.value)), submitPin, askToClear };
}
