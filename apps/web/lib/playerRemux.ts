import { REMUX_START_HEADER, REMUX_START_PARAM } from '@omnarr/contracts/stream';

const START_DIGITS = 3;
const BUSY = 503;
export const BUSY_TRIES = 5;
const BUSY_WAIT_SECONDS = 1;
export const BUSY_WAIT_MS = BUSY_WAIT_SECONDS * 1000;

export function remuxUrlAt(url: string, at: number): string {
  const remux = new URL(url);
  remux.searchParams.set(REMUX_START_PARAM, Math.max(0, at).toFixed(START_DIGITS));
  return remux.toString();
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get('Retry-After'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : BUSY_WAIT_MS;
}

const waited = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(!signal.aborted), ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve(false);
      },
      { once: true },
    );
  });

const remuxStartOf = (response: Response | undefined): number | undefined => {
  const header = response?.ok ? response.headers.get(REMUX_START_HEADER) : null;
  const start = header === null ? NaN : Number(header);
  return Number.isFinite(start) ? start : undefined;
};

export async function fetchRemuxStart(url: string, signal: AbortSignal, tries = BUSY_TRIES): Promise<number | undefined> {
  const response = await fetch(url, { method: 'HEAD', signal }).catch(() => undefined);
  if (response?.status !== BUSY || tries <= 1) return remuxStartOf(response);
  return (await waited(retryAfterMs(response), signal)) ? fetchRemuxStart(url, signal, tries - 1) : undefined;
}

export const switchesAudioInPlace = (): boolean => typeof HTMLMediaElement !== 'undefined' && 'audioTracks' in HTMLMediaElement.prototype;
