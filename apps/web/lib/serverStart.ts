import { type Ref, shallowRef } from 'vue';

export const CONNECTING_AFTER_MS = 1_000;
export const MESSAGE_AFTER_MS = 10_000;
export const RETRY_GAP_MS = 2_000;
export const SHORTEST_TRY_MS = 1_000;
export const LONGEST_TRY_MS = 10_000;

const FIRST_ATTEMPT_LIMIT_MS = 10_000;
const LONGEST_ATTEMPT_LIMIT_MS = 30_000;

export type StartScreen = { kind: 'blank' } | { kind: 'connecting' } | { kind: 'message'; trying: boolean; stillDown: boolean };

export type ServerStart = {
  screen: Readonly<Ref<StartScreen>>;
  isOpen(): boolean;
  untilAnswered<Answer>(ask: (signal: AbortSignal) => Promise<Answer>, reconnect: () => void): Promise<Answer>;
  tryAgain(): void;
  open(): void;
};

const attemptLimitMs = (attempt: number) => Math.min(attempt * FIRST_ATTEMPT_LIMIT_MS, LONGEST_ATTEMPT_LIMIT_MS);

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createServerStart(): ServerStart {
  const screen = shallowRef<StartScreen>({ kind: 'blank' });
  let opened = false;
  let cutAttempt = () => {};
  let endTry = () => {};

  const clock = [
    setTimeout(() => (screen.value = { kind: 'connecting' }), CONNECTING_AFTER_MS),
    setTimeout(() => (screen.value = { kind: 'message', trying: false, stillDown: false }), MESSAGE_AFTER_MS),
  ];

  async function untilAnswered<Answer>(ask: (signal: AbortSignal) => Promise<Answer>, reconnect: () => void): Promise<Answer> {
    for (let attempt = 1; ; attempt++) {
      const controller = new AbortController();
      const { signal } = controller;
      const cut = () => controller.abort();
      const whenCut = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      const noAnswer = whenCut.then(() => Promise.reject(new Error('The server did not answer')));
      const limit = setTimeout(cut, attemptLimitMs(attempt));
      cutAttempt = cut;
      try {
        return await Promise.race([ask(signal), noAnswer]);
      } catch (error) {
        if (!signal.aborted) {
          console.warn('Opening the page failed, trying again', error);
          endTry();
          await Promise.race([whenCut, delay(RETRY_GAP_MS)]);
        }
      } finally {
        clearTimeout(limit);
      }
      cut();
      reconnect();
    }
  }

  function tryAgain() {
    if (screen.value.kind !== 'message' || screen.value.trying) return;
    screen.value = { ...screen.value, trying: true };
    const failed = new Promise<void>((resolve) => (endTry = resolve));
    void Promise.race([Promise.all([failed, delay(SHORTEST_TRY_MS)]), delay(LONGEST_TRY_MS)]).then(() => {
      screen.value = { kind: 'message', trying: false, stillDown: true };
    });
    cutAttempt();
  }

  function open() {
    opened = true;
    clock.forEach(clearTimeout);
  }

  return { screen, isOpen: () => opened, untilAnswered, tryAgain, open };
}
