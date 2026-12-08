import type {
  ClearPinResult,
  DeviceViewerDto,
  PollDeviceCodeResult,
  RemoveDeviceViewerResult,
  RequestDeviceCodeResult,
  SetPinResult,
  SwitchDeviceViewerResult,
} from '@omnarr/contracts';
import { describe, expect, test, vi } from 'vite-plus/test';

import { classifyTvKey, moveWithinZone } from '../lib/focus';
import {
  callChangeServer,
  createCodePoller,
  displayLinkAddress,
  hasChangeServerBridge,
  linkQrUrl,
  parseTvDeviceInfo,
  type CodeScreenState,
} from '../lib/tvCodePoller';
import {
  createDeviceStore,
  resolveTvLaunch,
  TV_CODE_PATH,
  TV_PIN_PATH,
  TV_WHO_PATH,
  tvAutoSwitchRoute,
  tvLaunchDecision,
  tvSessionEndedTarget,
  type KeyValueStorage,
} from '../lib/tvLaunch';
import {
  appendPinDigit,
  backFromPinRoute,
  createPinManageState,
  deletePinDigit,
  managePinFlow,
  PIN_ARRIVAL_KEY,
  pinDigitFromKey,
  pinKeypadZones,
  pinLockoutText,
  pinManageHeading,
  unlockPinFlow,
} from '../lib/tvPin';
import {
  ADD_VIEWER_ITEM_ID,
  diffRemovedViewers,
  MANAGE_ITEM_ID,
  manageZones,
  pickerArrivalItemId,
  pickerZones,
  removeViewerFlow,
  selectViewerFlow,
  signedOutToastText,
} from '../lib/tvWho';

function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
}

const sam: DeviceViewerDto = { id: 'u1', username: 'Sam', hasPin: false, lockedUntil: null };
const mia: DeviceViewerDto = { id: 'u2', username: 'Mia', hasPin: true, lockedUntil: null };
const leo: DeviceViewerDto = { id: 'u3', username: 'Leo', hasPin: false, lockedUntil: null };

describe('URL, device info and bridge helpers', () => {
  test('formats link display address and QR URL with formatted code', () => {
    expect(displayLinkAddress('https://omnarr.home.example')).toBe('omnarr.home.example/link');
    expect(displayLinkAddress('http://192.168.1.20:3000/')).toBe('192.168.1.20:3000/link');
    expect(linkQrUrl('https://omnarr.home.example/', 'kdrw7hxp')).toBe('https://omnarr.home.example/link?code=KDRW-7HXP');
  });

  test('parses Fire TV and Android TV user agents', () => {
    expect(parseTvDeviceInfo('Mozilla/5.0 (Linux; Android 11; AFTMM Build/NS6281) OmnarrTV/100.1.0')).toEqual({
      deviceKind: 'Fire TV',
      deviceModel: 'AFTMM',
    });
    expect(parseTvDeviceInfo('Mozilla/5.0 (Linux; Android 14; Chromecast Build/UTT1) OmnarrTV/100.1.0')).toEqual({
      deviceKind: 'Android TV',
      deviceModel: 'Chromecast',
    });
  });

  test('detects and calls window.OmnarrTV.changeServer when the shell bridge is present', () => {
    const changeServer = vi.fn();
    expect(hasChangeServerBridge({ OmnarrTV: { changeServer } })).toBe(true);
    expect(callChangeServer({ OmnarrTV: { changeServer } })).toBe(true);
    expect(changeServer).toHaveBeenCalledTimes(1);
    expect(hasChangeServerBridge({})).toBe(false);
    expect(callChangeServer({})).toBe(false);
    expect(callChangeServer(undefined)).toBe(false);
  });
});

describe('createCodePoller', () => {
  test('requests a code, polls until approved, stores device token and exchanges session', async () => {
    let clock = 1_000;
    const scheduled: { fn: () => void; ms: number }[] = [];
    const store = createDeviceStore(memoryStorage(), memoryStorage());
    const states: CodeScreenState[] = [];
    const approved: string[] = [];

    const requestCode = vi.fn(async (): Promise<RequestDeviceCodeResult> => ({
      code: 'KDRW-7HXP',
      pollToken: 'poll-1',
      expiresAt: clock + 600_000,
      pollIntervalMs: 5_000,
    }));

    const pollResults: PollDeviceCodeResult[] = [
      { status: 'pending' },
      { status: 'slowDown', retryAfterMs: 8_000 },
      {
        status: 'approved',
        deviceId: 'dev-1',
        deviceToken: 'tok-abc',
        oneTimeToken: 'ott-xyz',
        viewer: { id: 'u1', username: 'Sam', role: 'viewer' },
      },
    ];
    const pollCode = vi.fn(async () => pollResults.shift()!);
    const exchangeSession = vi.fn(async () => {});

    const poller = createCodePoller({
      requestCode,
      pollCode,
      exchangeSession,
      store,
      deviceInfo: { deviceKind: 'Fire TV', deviceModel: 'AFTMM' },
      now: () => clock,
      schedule: (fn, ms) => {
        scheduled.push({ fn, ms });
        return scheduled.length as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: () => {},
      onState: (state) => states.push(state),
      onApproved: (viewer) => approved.push(viewer.username),
    });

    poller.start();
    await vi.waitFor(() => expect(requestCode).toHaveBeenCalledTimes(1));
    expect(states.at(-1)).toEqual({ status: 'showing', code: 'KDRW-7HXP', expiresAt: 601_000 });

    clock += 5_000;
    scheduled.pop()!.fn();
    await vi.waitFor(() => expect(pollCode).toHaveBeenCalledTimes(1));

    clock += 5_000;
    scheduled.pop()!.fn();
    await vi.waitFor(() => expect(pollCode).toHaveBeenCalledTimes(2));
    expect(scheduled.at(-1)?.ms).toBe(8_000);

    clock += 8_000;
    scheduled.pop()!.fn();
    await vi.waitFor(() => expect(approved).toEqual(['Sam']));

    expect(exchangeSession).toHaveBeenCalledWith('ott-xyz');
    expect(store.getToken()).toBe('tok-abc');
    expect(store.getLastViewerId()).toBe('u1');
    expect(store.isLaunched()).toBe(true);
  });

  test('automatically requests a new code on expiry and recovers from unreachable server', async () => {
    let clock = 1_000;
    const scheduled: { fn: () => void; ms: number }[] = [];
    const store = createDeviceStore(memoryStorage(), memoryStorage());
    const states: CodeScreenState[] = [];

    const requestCode = vi
      .fn<() => Promise<RequestDeviceCodeResult>>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ code: 'AAAA-BBBB', pollToken: 'poll-1', expiresAt: 10_000, pollIntervalMs: 5_000 })
      .mockResolvedValueOnce({ code: 'CCCC-DDDD', pollToken: 'poll-2', expiresAt: 610_000, pollIntervalMs: 5_000 });
    const pollCode = vi.fn<() => Promise<PollDeviceCodeResult>>().mockResolvedValueOnce({ status: 'expired' });

    const poller = createCodePoller({
      requestCode,
      pollCode,
      exchangeSession: async () => {},
      store,
      deviceInfo: {},
      now: () => clock,
      schedule: (fn, ms) => {
        scheduled.push({ fn, ms });
        return scheduled.length as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: () => {},
      onState: (state) => states.push(state),
      onApproved: () => {},
    });

    poller.start();
    await vi.waitFor(() => expect(states.at(-1)).toEqual({ status: 'unreachable', code: null }));

    poller.retry();
    await vi.waitFor(() => expect(states.at(-1)).toEqual({ status: 'showing', code: 'AAAA-BBBB', expiresAt: 10_000 }));

    clock = 6_000;
    scheduled.pop()!.fn();
    await vi.waitFor(() => expect(states.at(-1)).toEqual({ status: 'showing', code: 'CCCC-DDDD', expiresAt: 610_000 }));
    poller.stop();
  });

  test('adding a second Viewer keeps existing deviceToken when pollCode returns deviceToken null', async () => {
    const store = createDeviceStore(memoryStorage(), memoryStorage());
    store.setToken('existing-device-token');
    const scheduled: { fn: () => void; ms: number }[] = [];
    const approved: string[] = [];

    const requestCode = vi.fn(async (): Promise<RequestDeviceCodeResult> => ({
      code: 'MNPQ-2345',
      pollToken: 'poll-2',
      expiresAt: 600_000,
      pollIntervalMs: 5_000,
    }));
    const pollCode = vi.fn(async (): Promise<PollDeviceCodeResult> => ({
      status: 'approved',
      deviceId: 'dev-1',
      deviceToken: null,
      oneTimeToken: 'ott-2',
      viewer: { id: 'u2', username: 'Mia', role: 'viewer' },
    }));

    const poller = createCodePoller({
      requestCode,
      pollCode,
      exchangeSession: async () => {},
      store,
      deviceInfo: { deviceKind: 'Android TV' },
      now: () => 1_000,
      schedule: (fn, ms) => {
        scheduled.push({ fn, ms });
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      cancel: () => {},
      onState: () => {},
      onApproved: (viewer) => approved.push(viewer.username),
    });

    poller.start();
    await vi.waitFor(() =>
      expect(requestCode).toHaveBeenCalledWith({ deviceToken: 'existing-device-token', deviceKind: 'Android TV', deviceModel: undefined }),
    );
    scheduled.pop()!.fn();
    await vi.waitFor(() => expect(approved).toEqual(['Mia']));
    expect(store.getToken()).toBe('existing-device-token');
    expect(store.getLastViewerId()).toBe('u2');
  });
});

describe('Who is watching, Manage and Select/Remove flows (canonical FocusZone)', () => {
  const viewers = [sam, mia, leo];

  test('arrival focuses last Viewer, explicit param, or first Viewer; D-pad moves along tiles without wrap', () => {
    expect(pickerArrivalItemId(viewers, { lastViewerId: 'u2' })).toBe('u2');
    expect(pickerArrivalItemId(viewers, { focusParam: 'add', lastViewerId: 'u2' })).toBe(ADD_VIEWER_ITEM_ID);
    expect(pickerArrivalItemId(viewers, { focusParam: 'viewer:u3', lastViewerId: 'u2' })).toBe('u3');
    expect(pickerArrivalItemId(viewers, { focusParam: 'first', lastViewerId: 'u2' })).toBe('u1');

    const zone = pickerZones(viewers)[0]!;
    expect(moveWithinZone(zone, 'u1', 'left')).toBeUndefined();
    expect(moveWithinZone(zone, 'u1', 'right')).toBe('u2');
    expect(moveWithinZone(zone, 'u2', 'right')).toBe('u3');
    expect(moveWithinZone(zone, 'u3', 'right')).toBe(ADD_VIEWER_ITEM_ID);
    expect(moveWithinZone(zone, ADD_VIEWER_ITEM_ID, 'right')).toBe(MANAGE_ITEM_ID);
    expect(moveWithinZone(zone, MANAGE_ITEM_ID, 'right')).toBeUndefined();
    expect(classifyTvKey('Select')).toBe('select');
    expect(classifyTvKey('Backspace')).toBe('back');
  });

  test('selectViewerFlow signs in Viewer without PIN immediately and routes PIN/locked Viewers to /tv/pin', async () => {
    const switchViewer = vi
      .fn<(viewerId: string) => Promise<SwitchDeviceViewerResult>>()
      .mockResolvedValueOnce({ ok: true, oneTimeToken: 'ott-1', viewer: { id: 'u1', username: 'Sam', role: 'viewer' } })
      .mockResolvedValueOnce({ error: 'pinRequired' })
      .mockResolvedValueOnce({ error: 'notOnDevice' });

    expect(await selectViewerFlow(sam, { switchViewer })).toEqual({ kind: 'navigate', to: '/watch', replace: true });
    expect(switchViewer).toHaveBeenCalledWith('u1');

    expect(await selectViewerFlow(mia, { switchViewer })).toEqual({ kind: 'navigate', to: '/tv/pin?viewerId=u2', replace: false });
    expect(switchViewer).toHaveBeenCalledTimes(1);

    expect(await selectViewerFlow(leo, { switchViewer })).toEqual({ kind: 'navigate', to: '/tv/pin?viewerId=u3', replace: false });
    expect(await selectViewerFlow(sam, { switchViewer })).toEqual({ kind: 'toast', message: 'Sam was signed out of this TV.' });
  });

  test('removeViewerFlow removes a Viewer, handles notOnDevice, and routes to /tv/code when none remain', async () => {
    const zones = manageZones(viewers);
    expect(zones[0]!.id).toBe('done');
    expect(moveWithinZone(zones[1]!, 'u1', 'right')).toBe('u2');

    const removeViewer = vi
      .fn<(viewerId: string) => Promise<RemoveDeviceViewerResult>>()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ error: 'notOnDevice' })
      .mockResolvedValueOnce({ ok: true });

    expect(await removeViewerFlow(mia, viewers, { removeViewer })).toEqual({ kind: 'stayManage', focusViewerId: 'u1' });
    expect(await removeViewerFlow(leo, [sam, leo], { removeViewer })).toEqual({
      kind: 'stayManage',
      focusViewerId: 'u1',
      toast: 'Leo was signed out of this TV.',
    });
    expect(await removeViewerFlow(sam, [sam], { removeViewer })).toEqual({ kind: 'toCode' });
    expect(diffRemovedViewers(viewers, [sam, leo], new Set(['u2']))).toEqual([]);
    expect(diffRemovedViewers(viewers, [sam, leo], new Set())).toEqual([mia]);
  });
});

describe('PIN keypad, unlock flow and manage PIN flow', () => {
  test('keypad FocusZone starts on 5, skips empty cell left of 0, and disables all keys when locked', () => {
    expect(PIN_ARRIVAL_KEY).toBe('5');
    const [keypad] = pinKeypadZones({ disabled: false, showClearButton: true });
    expect(moveWithinZone(keypad!, '5', 'up')).toBe('2');
    expect(moveWithinZone(keypad!, '5', 'down')).toBe('8');
    expect(moveWithinZone(keypad!, '8', 'down')).toBe('0');
    expect(moveWithinZone(keypad!, '0', 'left')).toBeUndefined();
    expect(moveWithinZone(keypad!, '0', 'right')).toBe('delete');

    const [lockedKeypad] = pinKeypadZones({ disabled: true, showClearButton: false });
    expect(lockedKeypad!.items.every((item) => item.disabled)).toBe(true);
    expect(pinDigitFromKey('7')).toBe('7');
    expect(pinDigitFromKey('Enter')).toBeNull();
    expect(appendPinDigit('123', '4')).toBe('1234');
    expect(deletePinDigit('123')).toBe('12');
  });

  test('unlockPinFlow handles ok, wrongPin, locked, signedOut and Back returns to picker with Viewer focused', async () => {
    const switchViewer = vi
      .fn<(viewerId: string, pin: string) => Promise<SwitchDeviceViewerResult>>()
      .mockResolvedValueOnce({ error: 'wrongPin', attemptsRemaining: 4 })
      .mockResolvedValueOnce({ error: 'locked', lockedUntil: 300_000 })
      .mockResolvedValueOnce({ error: 'signedOut' })
      .mockResolvedValueOnce({ ok: true, oneTimeToken: 'ott-2', viewer: { id: 'u2', username: 'Mia', role: 'viewer' } });

    expect(await unlockPinFlow(mia, '0000', { switchViewer })).toEqual({ kind: 'wrongPin', message: 'Wrong PIN.' });
    expect(await unlockPinFlow(mia, '0000', { switchViewer })).toEqual({ kind: 'locked', lockedUntil: 300_000 });
    expect(pinLockoutText(300_000, 0)).toBe('Too many tries. Try again in 5 minutes.');
    expect(await unlockPinFlow(mia, '0000', { switchViewer })).toEqual({
      kind: 'navigate',
      to: '/tv/who?signedOut=Mia&focus=first',
    });
    expect(await unlockPinFlow(mia, '1234', { switchViewer })).toEqual({ kind: 'navigate', to: '/watch' });
    expect(backFromPinRoute({ isManageMode: false, viewerId: 'u2', returnTo: '/watch' })).toBe('/tv/who?focus=viewer:u2');
    expect(backFromPinRoute({ isManageMode: true, viewerId: '', returnTo: '/watch/library' })).toBe('/watch/library');
  });

  test('managePinFlow sets, changes, clears PIN and maps every SetPinResult/ClearPinResult error', async () => {
    const setPin = vi
      .fn<(args: { pin: string; currentPin?: string }) => Promise<SetPinResult>>()
      .mockResolvedValueOnce({ error: 'invalidPin' })
      .mockResolvedValueOnce({ error: 'wrongPin', attemptsRemaining: 4 })
      .mockResolvedValueOnce({ ok: true });
    const clearPin = vi
      .fn<(args: { currentPin?: string }) => Promise<ClearPinResult>>()
      .mockResolvedValueOnce({ error: 'locked', lockedUntil: 120_000 })
      .mockResolvedValueOnce({ ok: true });

    const setStart = createPinManageState(false);
    expect(pinManageHeading(setStart)).toEqual({ heading: 'New PIN', prompt: 'Enter your PIN', showClearButton: false });
    const stepConfirm = await managePinFlow(setStart, '1234', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    expect(stepConfirm.kind).toBe('state');
    if (stepConfirm.kind !== 'state') return;

    const invalid = await managePinFlow(stepConfirm.state, '1234', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    expect(invalid).toMatchObject({ kind: 'state', message: 'PIN must be 4 digits.' });

    const changeStart = createPinManageState(true);
    expect(pinManageHeading(changeStart).showClearButton).toBe(true);
    const afterCurrent = await managePinFlow(changeStart, '9999', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    if (afterCurrent.kind !== 'state') return;
    const afterNew = await managePinFlow(afterCurrent.state, '2222', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    if (afterNew.kind !== 'state') return;
    const wrongCurrent = await managePinFlow(afterNew.state, '2222', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    expect(wrongCurrent).toMatchObject({ kind: 'state', message: 'Wrong PIN.' });

    const afterGoodCurrent = await managePinFlow(changeStart, '1111', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    if (afterGoodCurrent.kind !== 'state') return;
    const afterGoodNew = await managePinFlow(afterGoodCurrent.state, '2222', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    if (afterGoodNew.kind !== 'state') return;
    const changed = await managePinFlow(afterGoodNew.state, '2222', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin });
    expect(changed).toEqual({ kind: 'navigate', to: '/watch' });

    const clearState = { ...changeStart, step: 'clearCurrent' as const };
    expect(await managePinFlow(clearState, '0000', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin })).toEqual({
      kind: 'locked',
      lockedUntil: 120_000,
    });
    expect(await managePinFlow(clearState, '1111', { username: 'Mia', returnTo: '/watch' }, { setPin, clearPin })).toEqual({
      kind: 'navigate',
      to: '/watch',
    });
    expect(signedOutToastText('Mia', 'wrongPin')).toBe('Mia was signed out of this TV. Add them again with a code.');
  });
});

describe('tvLaunchDecision, autoSwitchRoute and session-ended recheck', () => {
  test('never intercepts non-player/non-tv admin paths', () => {
    expect(tvLaunchDecision({ hasDeviceToken: false, viewers: [], activeViewerId: 'u1', launched: false, path: '/library' })).toEqual({
      action: 'stay',
    });
  });

  test('no device token or no viewers goes to code screen; single viewer without PIN goes home with launch side effects', () => {
    expect(tvLaunchDecision({ hasDeviceToken: false, viewers: [], activeViewerId: null, launched: false, path: '/watch' })).toEqual({
      action: 'navigate',
      to: TV_CODE_PATH,
    });
    expect(tvLaunchDecision({ hasDeviceToken: true, viewers: [sam], activeViewerId: 'u1', launched: false, path: '/watch' })).toEqual({
      action: 'navigate',
      to: '/watch',
      markLaunched: true,
      rememberViewerId: 'u1',
    });
    expect(tvLaunchDecision({ hasDeviceToken: true, viewers: [sam], activeViewerId: null, launched: false, path: '/watch' })).toEqual({
      action: 'autoSwitch',
      viewer: sam,
    });
    expect(tvAutoSwitchRoute('u1', { error: 'pinRequired' })).toBe(`${TV_PIN_PATH}?viewerId=u1`);
    expect(tvAutoSwitchRoute('u1', { error: 'locked', lockedUntil: 999 })).toBe(`${TV_PIN_PATH}?viewerId=u1`);
    expect(tvAutoSwitchRoute('u1', { error: 'notOnDevice' })).toBe(TV_CODE_PATH);
  });

  test('multiple viewers opens picker on launch; single viewer with PIN opens PIN screen; session ended routes cleanly', () => {
    expect(tvLaunchDecision({ hasDeviceToken: true, viewers: [mia], activeViewerId: 'u2', launched: false, path: '/watch' })).toEqual({
      action: 'navigate',
      to: `${TV_PIN_PATH}?viewerId=u2`,
    });
    expect(tvLaunchDecision({ hasDeviceToken: true, viewers: [sam, mia], activeViewerId: 'u1', launched: false, path: '/watch' })).toEqual({
      action: 'navigate',
      to: TV_WHO_PATH,
    });
    expect(tvSessionEndedTarget(null, true, '/watch')).toBe(TV_WHO_PATH);
    expect(tvSessionEndedTarget(null, false, '/watch')).toBe(TV_CODE_PATH);
    expect(tvSessionEndedTarget(null, true, TV_WHO_PATH)).toBeUndefined();
    expect(tvSessionEndedTarget('viewer', true, '/watch')).toBeUndefined();
  });

  test('resolveTvLaunch runs autoSwitch end-to-end and routes switch failures to /tv/pin or /tv/code', async () => {
    const store = createDeviceStore(memoryStorage(), memoryStorage());
    store.setToken('dev-tok');
    const exchangeSession = vi.fn(async () => {});
    const switchViewer = vi
      .fn<(token: string, viewerId: string) => Promise<SwitchDeviceViewerResult>>()
      .mockResolvedValueOnce({ ok: true, oneTimeToken: 'ott-1', viewer: { id: 'u1', username: 'Sam', role: 'viewer' } })
      .mockResolvedValueOnce({ error: 'pinRequired' })
      .mockResolvedValueOnce({ error: 'notOnDevice' });

    const deps = {
      store,
      getActiveViewerId: async () => null,
      listViewers: async () => [sam],
      switchViewer,
      exchangeSession,
    };

    expect(await resolveTvLaunch('/watch', null, deps)).toBeUndefined();
    expect(exchangeSession).toHaveBeenCalledWith('ott-1');
    expect(store.isLaunched()).toBe(true);
    expect(store.getLastViewerId()).toBe('u1');

    store.resetLaunched();
    expect(await resolveTvLaunch('/watch', null, deps)).toBe(`${TV_PIN_PATH}?viewerId=u1`);

    store.resetLaunched();
    expect(await resolveTvLaunch('/watch', null, deps)).toBe(TV_CODE_PATH);

    const emptyStore = createDeviceStore(memoryStorage(), memoryStorage());
    emptyStore.setToken('stale-tok');
    expect(
      await resolveTvLaunch('/watch', null, {
        ...deps,
        store: emptyStore,
        listViewers: async () => [],
      }),
    ).toBe(TV_CODE_PATH);
    expect(emptyStore.getToken()).toBeNull();
  });
});
