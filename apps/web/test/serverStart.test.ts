import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { ref } from 'vue';

import { CONNECTING_AFTER_MS, createServerStart, LONGEST_TRY_MS, MESSAGE_AFTER_MS, RETRY_GAP_MS, type ServerStart, SHORTEST_TRY_MS } from '../lib/serverStart';

type Server = 'answers' | 'refuses' | 'hangs';

function startAgainst(initial: Server) {
  let server = initial;
  const signals: AbortSignal[] = [];
  const ask = vi.fn((signal: AbortSignal) => {
    signals.push(signal);
    if (server === 'answers') return Promise.resolve('page');
    if (server === 'refuses') return Promise.reject(new Error('refused'));
    return new Promise<string>(() => {});
  });
  const start = createServerStart();
  const page = vi.fn();
  void start
    .untilAnswered(ask, () => {})
    .then((answer) => {
      page(answer);
      start.open();
    });
  return { start, ask, page, signals, become: (next: Server) => void (server = next) };
}

const message = (trying: boolean, stillDown: boolean) => ({ kind: 'message', trying, stillDown });

describe('createServerStart', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test('a server that answers opens the page at once and never shows a screen', async () => {
    const { start, page } = startAgainst('answers');
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS);
    expect(page).toHaveBeenCalledWith('page');
    expect(start.screen.value).toEqual({ kind: 'blank' });
  });

  test.each<Server>(['refuses', 'hangs'])('a server that %s: blank, then connecting, then the message', async (server) => {
    const { start } = startAgainst(server);
    expect(start.screen.value).toEqual({ kind: 'blank' });
    await vi.advanceTimersByTimeAsync(CONNECTING_AFTER_MS);
    expect(start.screen.value).toEqual({ kind: 'connecting' });
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS - CONNECTING_AFTER_MS);
    expect(start.screen.value).toEqual(message(false, false));
  });

  test('the wait for the page counts towards the time to each screen', async () => {
    const start = createServerStart(CONNECTING_AFTER_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(start.screen.value).toEqual({ kind: 'connecting' });
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS - CONNECTING_AFTER_MS);
    expect(start.screen.value).toEqual(message(false, false));
  });

  test.each<Server>(['refuses', 'hangs'])('when a server that %s answers again, the page opens with no press', async (server) => {
    const { page, become } = startAgainst(server);
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS);
    expect(page).not.toHaveBeenCalled();
    become('answers');
    await vi.runOnlyPendingTimersAsync();
    expect(page).toHaveBeenCalledTimes(1);
  });

  test('the next try waits for what must come before it, and only an answer counts as one', async () => {
    const start = createServerStart();
    const ask = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue('page');
    let connect = () => {};
    const page = start.untilAnswered(ask, () => new Promise<void>((resolve) => (connect = resolve)));
    await vi.advanceTimersByTimeAsync(RETRY_GAP_MS * 10);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(start.isAnswered.value).toBe(false);
    connect();
    expect(await page).toBe('page');
    expect(start.isAnswered.value).toBe(true);
  });

  test('Try again gives up a hung attempt and opens the page at once', async () => {
    const { start, page, signals, become } = startAgainst('hangs');
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS);
    const hung = signals.at(-1)!;
    become('answers');
    start.tryAgain();
    await vi.advanceTimersByTimeAsync(0);
    expect(hung.aborted).toBe(true);
    expect(page).toHaveBeenCalledTimes(1);
  });

  test('a try refused at once still shows, then says the server still does not answer', async () => {
    const { start } = startAgainst('refuses');
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS);
    start.tryAgain();
    await vi.advanceTimersByTimeAsync(0);
    expect(start.screen.value).toEqual(message(true, false));
    await vi.advanceTimersByTimeAsync(SHORTEST_TRY_MS);
    expect(start.screen.value).toEqual(message(false, true));
  });

  test('a try without an answer ends, more presses meanwhile do nothing, and the next try works the same', async () => {
    const { start, ask } = startAgainst('hangs');
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS);
    for (const stillDown of [false, true]) {
      start.tryAgain();
      await vi.advanceTimersByTimeAsync(LONGEST_TRY_MS / 2);
      const asked = ask.mock.calls.length;
      start.tryAgain();
      await vi.advanceTimersByTimeAsync(0);
      expect(ask).toHaveBeenCalledTimes(asked);
      expect(start.screen.value).toEqual(message(true, stillDown));
      await vi.advanceTimersByTimeAsync(LONGEST_TRY_MS / 2);
      expect(start.screen.value).toEqual(message(false, true));
    }
  });
});

describe('the first page', () => {
  const never = new Promise<never>(() => {});
  const list = () => Promise.resolve({ page: 'list' });
  let start: ServerStart;

  beforeEach(() => void (start = createServerStart()));
  afterEach(() => start.open());

  test("is the phone's own once omnarr can't be reached", async () => {
    const isReached = ref(true);
    const opened = vi.fn();
    void start.firstPage(never, isReached, list).then(opened);
    await Promise.resolve();
    expect(opened).not.toHaveBeenCalled();
    isReached.value = false;
    await vi.waitFor(() => expect(opened).toHaveBeenCalledExactlyOnceWith({ from: 'phone', page: 'list' }));
    expect(start.isFromPhone()).toBe(true);
  });

  test("stays the server's when omnarr can't be reached later on", async () => {
    const isReached = ref(true);
    const keptOnPhone = vi.fn(list);
    expect(await start.firstPage(Promise.resolve('home'), isReached, keptOnPhone)).toEqual({ from: 'server', page: 'home' });
    isReached.value = false;
    await vi.waitFor(() => expect(keptOnPhone).toHaveResolved());
    expect(start.isFromPhone()).toBe(false);
  });

  test.each([
    ['holds nothing', () => Promise.resolve(undefined)],
    ['has not said what it holds', () => never],
    ['fails to read what it holds', () => Promise.reject(new Error('storage failed'))],
  ])('waits for the server when the phone %s', async (_phone, keptOnPhone) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let answer = (_page: string) => {};
    const first = start.firstPage(new Promise<string>((resolve) => (answer = resolve)), ref(false), keptOnPhone);
    answer('home');
    expect(await first).toEqual({ from: 'server', page: 'home' });
  });
});
