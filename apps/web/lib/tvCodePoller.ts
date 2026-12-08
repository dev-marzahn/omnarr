import {
  DEVICE_CODE_POLL_INTERVAL_MS,
  formatDeviceCode,
  type PollDeviceCodeResult,
  type RequestDeviceCodeRequest,
  type RequestDeviceCodeResult,
  type SignedInViewerDto,
} from '@omnarr/contracts';

import type { DeviceStore } from './tvLaunch';

declare global {
  interface Window {
    OmnarrTV?: {
      changeServer?: () => void;
    };
  }
}

export function hasChangeServerBridge(win: Pick<Window, 'OmnarrTV'> | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  return typeof win?.OmnarrTV?.changeServer === 'function';
}

export function callChangeServer(win: Pick<Window, 'OmnarrTV'> | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  if (!hasChangeServerBridge(win)) return false;
  win!.OmnarrTV!.changeServer!();
  return true;
}

export function displayServerHost(origin: string): string {
  return origin.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export function displayLinkAddress(origin: string): string {
  return `${displayServerHost(origin)}/link`;
}

export function linkQrUrl(origin: string, code: string): string {
  const base = origin.replace(/\/+$/, '');
  return `${base}/link?code=${encodeURIComponent(formatDeviceCode(code))}`;
}

export function parseTvDeviceInfo(userAgent: string): { deviceKind?: string; deviceModel?: string } {
  const ua = userAgent.trim();
  if (!ua) return {};
  const isFire = /\bAFT[A-Z0-9]*\b|\bFire\s*TV\b|\bSilk\b/i.test(ua);
  const isAndroid = /\bAndroid\b/i.test(ua);
  const deviceKind = isFire ? 'Fire TV' : isAndroid ? 'Android TV' : 'TV';
  const androidModel = ua.match(/Android[^;)]*;\s*([^;)]+?)\s+Build\//i)?.[1]?.trim();
  const deviceModel = androidModel || (isFire ? 'Fire TV' : undefined);
  return { deviceKind, deviceModel };
}

export type CodeScreenState =
  | { status: 'loading' }
  | { status: 'showing'; code: string; expiresAt: number }
  | { status: 'unreachable'; code: string | null }
  | { status: 'approved'; viewer: SignedInViewerDto };

export type CodePollerDeps = {
  requestCode: (args: RequestDeviceCodeRequest) => Promise<RequestDeviceCodeResult>;
  pollCode: (args: { pollToken: string }) => Promise<PollDeviceCodeResult>;
  exchangeSession: (oneTimeToken: string) => Promise<void>;
  store: Pick<DeviceStore, 'getToken' | 'setToken' | 'setLastViewerId' | 'markLaunched'>;
  deviceInfo: { deviceKind?: string; deviceModel?: string };
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancel?: (id: ReturnType<typeof setTimeout>) => void;
  onState: (state: CodeScreenState) => void;
  onApproved: (viewer: SignedInViewerDto) => void;
};

export function createCodePoller(deps: CodePollerDeps) {
  const now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.cancel ?? ((id) => clearTimeout(id));

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: { code: string; pollToken: string; expiresAt: number; pollIntervalMs: number } | null = null;

  const clearTimer = () => {
    if (timer !== undefined) {
      cancel(timer);
      timer = undefined;
    }
  };

  async function requestFreshCode(): Promise<void> {
    clearTimer();
    if (stopped) return;
    try {
      const existingToken = deps.store.getToken();
      const result = await deps.requestCode({
        deviceToken: existingToken ?? undefined,
        deviceKind: deps.deviceInfo.deviceKind,
        deviceModel: deps.deviceInfo.deviceModel,
      });
      if (stopped) return;
      active = {
        code: formatDeviceCode(result.code),
        pollToken: result.pollToken,
        expiresAt: result.expiresAt,
        pollIntervalMs: Math.max(500, result.pollIntervalMs || DEVICE_CODE_POLL_INTERVAL_MS),
      };
      deps.onState({ status: 'showing', code: active.code, expiresAt: active.expiresAt });
      timer = schedule(() => void pollOnce(), active.pollIntervalMs);
    } catch {
      if (stopped) return;
      deps.onState({ status: 'unreachable', code: active?.code ?? null });
    }
  }

  async function pollOnce(): Promise<void> {
    clearTimer();
    if (stopped || !active) return;
    if (now() >= active.expiresAt) {
      await requestFreshCode();
      return;
    }

    try {
      const result = await deps.pollCode({ pollToken: active.pollToken });
      if (stopped) return;
      if (result.status === 'pending') {
        if (now() >= active.expiresAt) {
          await requestFreshCode();
          return;
        }
        timer = schedule(() => void pollOnce(), active.pollIntervalMs);
        return;
      }
      if (result.status === 'slowDown') {
        timer = schedule(() => void pollOnce(), Math.max(active.pollIntervalMs, result.retryAfterMs));
        return;
      }
      if (result.status === 'expired' || result.status === 'used' || result.status === 'invalid') {
        await requestFreshCode();
        return;
      }
      if (result.deviceToken) deps.store.setToken(result.deviceToken);
      await deps.exchangeSession(result.oneTimeToken);
      if (stopped) return;
      deps.store.setLastViewerId(result.viewer.id);
      deps.store.markLaunched();
      deps.onState({ status: 'approved', viewer: result.viewer });
      deps.onApproved(result.viewer);
    } catch {
      if (stopped) return;
      deps.onState({ status: 'unreachable', code: active?.code ?? null });
    }
  }

  return {
    start: () => {
      stopped = false;
      deps.onState({ status: 'loading' });
      void requestFreshCode();
    },
    retry: () => {
      if (stopped) return;
      if (active && now() < active.expiresAt) {
        deps.onState({ status: 'showing', code: active.code, expiresAt: active.expiresAt });
        void pollOnce();
      } else {
        deps.onState({ status: 'loading' });
        void requestFreshCode();
      }
    },
    stop: () => {
      stopped = true;
      clearTimer();
    },
  };
}
