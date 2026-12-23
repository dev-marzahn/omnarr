import { existsSync, writeFileSync } from 'node:fs';

import { afterEach, expect, test, vi } from 'vite-plus/test';

const { STALLED_MARKER: stalledMarker } = process.env;
if (!stalledMarker) throw new Error('STALLED_MARKER names the file that says the stall is over.');

const now = performance.now.bind(performance);
const waitPastTheLimit = () => {
  const until = now() + 600;
  while (now() < until);
};

let warm = false;
let runsInThisProcess = 0;

afterEach(() => {
  vi.useRealTimers();
});

test('slow on first use', () => {
  if (!warm) waitPastTheLimit();
  warm = true;
});

test('slow under a fake clock', () => {
  vi.useFakeTimers();
  waitPastTheLimit();
});

test('slow in one stall, and counts its runs', () => {
  runsInThisProcess += 1;
  if (!existsSync(stalledMarker)) waitPastTheLimit();
  writeFileSync(stalledMarker, '');
  expect(runsInThisProcess).toBe(1);
});

test('fast', () => {});
