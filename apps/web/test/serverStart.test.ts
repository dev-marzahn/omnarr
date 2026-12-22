import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { CONNECTING_AFTER_MS, createServerStart, LONGEST_TRY_MS, MESSAGE_AFTER_MS, SHORTEST_TRY_MS } from '../lib/serverStart';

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

  test.each<Server>(['refuses', 'hangs'])('when a server that %s answers again, the page opens with no press', async (server) => {
    const { page, become } = startAgainst(server);
    await vi.advanceTimersByTimeAsync(MESSAGE_AFTER_MS);
    expect(page).not.toHaveBeenCalled();
    become('answers');
    await vi.runOnlyPendingTimersAsync();
    expect(page).toHaveBeenCalledTimes(1);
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
