import { api } from '@omnarr/backend/api';
import type { RemoveDeviceViewerResult, SwitchDeviceViewerResult } from '@omnarr/contracts';

import { callChangeServer, hasChangeServerBridge } from '~/lib/tvCodePoller';
import { createDeviceStore, type DeviceStore } from '~/lib/tvLaunch';

let cachedStore: DeviceStore | undefined;

export function useDeviceStore(): DeviceStore {
  return (cachedStore ??= createDeviceStore(window.localStorage, window.sessionStorage));
}

export async function exchangeDeviceSession(oneTimeToken: string): Promise<void> {
  const { $auth } = useNuxtApp();
  const response = await $auth.$fetch('/device/exchange', {
    method: 'POST',
    body: { token: oneTimeToken },
  });
  if (response.error) {
    throw new Error(response.error.message ?? 'Device session exchange failed');
  }
  await $auth.getSession();
}

export function useDeviceToken() {
  const store = useDeviceStore();
  const token = useState<string | null>('tv-device-token', () => store.getToken());
  const set = (next: string) => {
    store.setToken(next);
    token.value = next;
  };
  const clear = () => {
    store.clearToken();
    token.value = null;
  };
  return { token: readonly(token), set, clear };
}

export function useDeviceViewers() {
  const { token } = useDeviceToken();
  return useQuery(
    api.devices.viewers.listViewers,
    computed(() => (token.value ? { deviceToken: token.value } : 'skip')),
  );
}

export function useDeviceActions() {
  const store = useDeviceStore();
  const { clear: clearToken } = useDeviceToken();
  const switchMutation = useMutation(api.devices.viewers.switchViewer);
  const removeMutation = useMutation(api.devices.viewers.removeViewer);
  const signOutMutation = useMutation(api.devices.viewers.signOut);
  const { $auth } = useNuxtApp();

  async function switchViewer(viewerId: string, pin?: string): Promise<SwitchDeviceViewerResult> {
    const deviceToken = store.getToken();
    if (!deviceToken) return { error: 'notOnDevice' };
    const result = await switchMutation({ deviceToken, viewerId, pin });
    if ('ok' in result) {
      await exchangeDeviceSession(result.oneTimeToken);
      store.setLastViewerId(result.viewer.id);
      store.markLaunched();
    }
    return result;
  }

  async function removeViewer(viewerId: string): Promise<RemoveDeviceViewerResult> {
    const deviceToken = store.getToken();
    if (!deviceToken) return { error: 'notOnDevice' };
    const result = await removeMutation({ deviceToken, viewerId });
    if ('ok' in result && store.getLastViewerId() === viewerId) {
      store.clearLastViewerId();
    }
    return result;
  }

  async function signOutCurrent(): Promise<RemoveDeviceViewerResult> {
    const deviceToken = store.getToken();
    if (!deviceToken) return { error: 'notOnDevice' };
    const result = await signOutMutation({ deviceToken });
    store.resetLaunched();
    await $auth.signOut().catch(() => {});
    return result;
  }

  function clearDevice() {
    clearToken();
    store.clearLastViewerId();
    store.resetLaunched();
  }

  return {
    switchViewer,
    removeViewer,
    signOutCurrent,
    clearDevice,
    canChangeServer: hasChangeServerBridge,
    changeServer: () => callChangeServer(),
  };
}

export function useTvToast() {
  const message = useState<string | null>('tv-toast-message', () => null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function show(text: string, durationMs = 6000) {
    if (timer !== undefined) clearTimeout(timer);
    message.value = text;
    timer = setTimeout(() => {
      message.value = null;
      timer = undefined;
    }, durationMs);
  }

  function clear() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    message.value = null;
  }

  return { message: readonly(message), show, clear };
}
