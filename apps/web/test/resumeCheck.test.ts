import type { UnitWatch } from '@omnarr/contracts';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { shallowRef } from 'vue';

import { partlyWatched } from '../lib/resumeCheck';

type Unit = { watch: UnitWatch };

const AT_TWENTY_MINUTES: Unit = { watch: { watched: false, resumeSeconds: 1200 } };
const NOT_STARTED: Unit = { watch: { watched: false, resumeSeconds: null } };
const A_MINUTE_MS = 60_000;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function tapToPlay() {
  const data = shallowRef<Unit | null>();
  const error = shallowRef<Error>();
  const server = { isReachable: true };
  const leaving = new AbortController();
  const tap: { answer?: Unit | 'plays' } = {};
  void partlyWatched({ data, error }, () => server.isReachable, leaving.signal).then((unit) => (tap.answer = unit ?? 'plays'));
  return { data, error, server, leaving, tap };
}

test.each([
  ['a position', AT_TWENTY_MINUTES, AT_TWENTY_MINUTES],
  ['no position', NOT_STARTED, 'plays'],
  ['a title that left the library', null, 'plays'],
])('a slow server is waited for, and its late answer counts: %s', async (_answer, unit, outcome) => {
  const { data, tap } = tapToPlay();
  await vi.advanceTimersByTimeAsync(A_MINUTE_MS);
  expect(tap.answer).toBeUndefined();
  data.value = unit;
  await vi.advanceTimersByTimeAsync(0);
  expect(tap.answer).toBe(outcome);
});

test('a server that goes out of reach, or refuses, no longer holds up the copy', async () => {
  const lost = tapToPlay();
  await vi.advanceTimersByTimeAsync(A_MINUTE_MS);
  lost.server.isReachable = false;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(lost.tap.answer).toBe('plays');

  const refused = tapToPlay();
  refused.error.value = new Error('refused');
  await vi.advanceTimersByTimeAsync(0);
  expect(refused.tap.answer).toBe('plays');
});
