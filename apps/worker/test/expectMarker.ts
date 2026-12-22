import type { Marker } from '@omnarr/contracts';
import { expect } from 'vite-plus/test';

import { THEME_SECONDS } from './fixtures/media/season.ts';

export const DETECTION_TOLERANCE_SECONDS = 3;

export function expectMarker(marker: Marker | undefined, startSeconds: number, endSeconds: number): void {
  expect(marker?.source).toBe('fingerprint');
  expect(Math.abs(marker!.startSeconds - startSeconds)).toBeLessThanOrEqual(DETECTION_TOLERANCE_SECONDS);
  expect(Math.abs(marker!.endSeconds - endSeconds)).toBeLessThanOrEqual(DETECTION_TOLERANCE_SECONDS);
}

export const expectThemeAt = (marker: Marker | undefined, startSeconds: number): void => expectMarker(marker, startSeconds, startSeconds + THEME_SECONDS);
