import type { PlaySourceFormat } from '@omnarr/contracts';

import type { SettledHeight } from './playerAuto';
import { decodes, type DecodeSupport } from './playerFormats';

export function browserDecodeSupport(): DecodeSupport {
  const probe = document.createElement('video');
  const viaMediaSource = (type: string) => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(type);
  return {
    typeSupported: (type) => viaMediaSource(type) || probe.canPlayType(type) !== '',
    hdrDisplay: window.matchMedia('(dynamic-range: high)').matches,
  };
}

let thisDevice: DecodeSupport | undefined;

export const decodesHere = (format: PlaySourceFormat | null): boolean => decodes(format, (thisDevice ??= browserDecodeSupport()));

const SETTLED_HEIGHT_KEY = 'omnarr.player.autoHeight';

export const browserSettledHeight: SettledHeight = {
  get: () => {
    try {
      const height = Number(localStorage.getItem(SETTLED_HEIGHT_KEY));
      return Number.isInteger(height) && height > 0 ? height : undefined;
    } catch {
      return undefined;
    }
  },
  set: (height) => {
    try {
      localStorage.setItem(SETTLED_HEIGHT_KEY, String(height));
      return true;
    } catch {
      return false;
    }
  },
};
