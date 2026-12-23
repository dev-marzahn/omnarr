import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { ref } from 'vue';

import { serverReach, SILENT_AFTER_MS } from '../lib/serverReach';
import { waitedForPageMs } from '../lib/waitForPage';

function phoneWith({ onLine, answering }: { onLine: boolean; answering: boolean }) {
  const network = Object.assign(new EventTarget(), { navigator: { onLine } });
  const isAnswering = ref(answering);
  return {
    isReached: serverReach(isAnswering, network),
    isAnswering,
    turnOnLine: (now: boolean) => {
      network.navigator.onLine = now;
      network.dispatchEvent(new Event(now ? 'online' : 'offline'));
    },
  };
}

describe('whether omnarr can be reached', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test('not from the first moment when the phone says it has no connection', () => {
    expect(phoneWith({ onLine: false, answering: false }).isReached.value).toBe(false);
  });

  test('no longer after 5 s without an answer, and again as soon as one comes', () => {
    const { isReached, isAnswering } = phoneWith({ onLine: true, answering: false });
    vi.advanceTimersByTime(SILENT_AFTER_MS - 1);
    expect(isReached.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isReached.value).toBe(false);
    isAnswering.value = true;
    expect(isReached.value).toBe(true);
  });

  test('the wait for the page counts towards the first 5 s only', () => {
    const isAnswering = ref(false);
    const isReached = serverReach(isAnswering, Object.assign(new EventTarget(), { navigator: { onLine: true } }), 1_000);
    vi.advanceTimersByTime(SILENT_AFTER_MS - 1_000);
    expect(isReached.value).toBe(false);
    isAnswering.value = true;
    isAnswering.value = false;
    vi.advanceTimersByTime(SILENT_AFTER_MS - 1);
    expect(isReached.value).toBe(true);
  });

  test.each([
    ['a kept page that came at once', { sinceOpenedMs: 200, fromServiceWorker: true }, 200],
    ['a kept page after a hung server', { sinceOpenedMs: 1_400, fromServiceWorker: true }, 1_000],
    ['a page straight from a slow server', { sinceOpenedMs: 4_000, fromServiceWorker: false }, 0],
  ])('%s counts as its wait', (_page, load, waited) => {
    expect(waitedForPageMs(load)).toBe(waited);
  });

  test('all the while when the connection comes back within 5 s', () => {
    const { isReached, isAnswering } = phoneWith({ onLine: true, answering: true });
    isAnswering.value = false;
    vi.advanceTimersByTime(SILENT_AFTER_MS - 1);
    isAnswering.value = true;
    vi.advanceTimersByTime(SILENT_AFTER_MS);
    expect(isReached.value).toBe(true);
  });

  test('not while the phone is in airplane mode, and once it is back only when the server answers', () => {
    const { isReached, isAnswering, turnOnLine } = phoneWith({ onLine: true, answering: true });
    turnOnLine(false);
    expect(isReached.value).toBe(false);
    isAnswering.value = false;
    turnOnLine(true);
    expect(isReached.value).toBe(false);
    isAnswering.value = true;
    expect(isReached.value).toBe(true);
  });
});
