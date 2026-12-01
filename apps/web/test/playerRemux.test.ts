import { REMUX_START_HEADER } from '@omnarr/contracts/stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { BUSY_TRIES, fetchRemuxStart } from '../lib/playerRemux';

const URL = 'http://stream/v1/file/ja?t=754.000';
const busy = () => new Response(null, { status: 503, headers: { 'Retry-After': '2' } });
const found = (start: string) => new Response(null, { status: 200, headers: { [REMUX_START_HEADER]: start } });

function answering(...responses: Response[]) {
  const fetch = vi.fn(() => Promise.resolve(responses.shift() ?? busy()));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("finding a remux's start", () => {
  test('reads the start the stream service found', async () => {
    answering(found('750.5'));
    await expect(fetchRemuxStart(URL, new AbortController().signal)).resolves.toBe(750.5);
  });

  test('asks again after the wait a busy stream service names', async () => {
    const fetch = answering(busy(), found('750'));
    const start = fetchRemuxStart(URL, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(start).resolves.toBe(750);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('gives up when the stream service stays busy', async () => {
    const fetch = answering();
    const start = fetchRemuxStart(URL, new AbortController().signal);
    await vi.runAllTimersAsync();
    await expect(start).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(BUSY_TRIES);
  });

  test('stops waiting when the play no longer needs the start', async () => {
    const fetch = answering(busy(), found('750'));
    const load = new AbortController();
    const start = fetchRemuxStart(URL, load.signal);
    await vi.advanceTimersByTimeAsync(500);
    load.abort();
    await expect(start).resolves.toBeUndefined();
    await vi.runAllTimersAsync();
    expect(fetch).toHaveBeenCalledOnce();
  });
});
