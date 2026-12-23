import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { readLastViewer, rememberSignOut, rememberViewer } from '../lib/lastViewer';

let kept: string | null;

beforeEach(() => {
  kept = null;
  vi.stubGlobal('localStorage', {
    getItem: () => kept,
    setItem: (_key: string, value: string) => void (kept = value),
  });
});

afterEach(() => vi.unstubAllGlobals());

test('the Viewer last signed in here is remembered, and so is that they signed out', () => {
  expect(readLastViewer()).toBeUndefined();
  rememberViewer('ana');
  expect(readLastViewer()).toEqual({ signedOut: false, viewerId: 'ana' });
  rememberSignOut();
  expect(readLastViewer()).toEqual({ signedOut: true });
});

test.each(['', 'ana', 'null', '{"signedOut":false}', '{"viewerId":"ana"}'])('a kept value omnarr cannot read (%s) counts as nobody known', (value) => {
  kept = value;
  expect(readLastViewer()).toBeUndefined();
});
