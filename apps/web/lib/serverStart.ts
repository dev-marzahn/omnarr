import { type Ref, ref, shallowRef } from 'vue';

import { reached } from './reached';

export const CONNECTING_AFTER_MS = 1_000;
export const MESSAGE_AFTER_MS = 10_000;
export const RETRY_GAP_MS = 2_000;
export const SHORTEST_TRY_MS = 1_000;
export const LONGEST_TRY_MS = 10_000;

const FIRST_ATTEMPT_LIMIT_MS = 10_000;
const LONGEST_ATTEMPT_LIMIT_MS = 30_000;

export type StartScreen = { kind: 'blank' } | { kind: 'connecting' } | { kind: 'message'; trying: boolean; stillDown: boolean };

type FirstPage<Page> = { from: 'server' | 'phone'; page: Page };

export type ServerStart = {
  screen: Readonly<Ref<StartScreen>>;
  isAnswered: Readonly<Ref<boolean>>;
  isOpen(): boolean;
  isFromPhone(): boolean;
  untilAnswered<Answer>(ask: (signal: AbortSignal) => Promise<Answer>, beforeNextTry: () => unknown): Promise<Answer>;
  firstPage<Page>(answer: Promise<Page>, isReached: Readonly<Ref<boolean>>, keptOnPhone: () => Promise<{ page: Page } | undefined>): Promise<FirstPage<Page>>;
  tryAgain(): void;
  open(): void;
};

export const attemptLimitMs = (attempt: number) => Math.min(attempt * FIRST_ATTEMPT_LIMIT_MS, LONGEST_ATTEMPT_LIMIT_MS);

export const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createServerStart(alreadyWaitedMs = 0): ServerStart {
  const screen = shallowRef<StartScreen>({ kind: 'blank' });
  const isAnswered = ref(false);
  let opened = false;
  let fromPhone = false;
  let cutAttempt = () => {};
  let endTry = () => {};

  const clock = [
    setTimeout(() => (screen.value = { kind: 'connecting' }), CONNECTING_AFTER_MS - alreadyWaitedMs),
    setTimeout(() => (screen.value = { kind: 'message', trying: false, stillDown: false }), MESSAGE_AFTER_MS - alreadyWaitedMs),
  ];

  async function untilAnswered<Answer>(ask: (signal: AbortSignal) => Promise<Answer>, beforeNextTry: () => unknown): Promise<Answer> {
    for (let attempt = 1; ; attempt++) {
      const controller = new AbortController();
      const { signal } = controller;
      const cut = () => controller.abort();
      const whenCut = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      const noAnswer = whenCut.then(() => Promise.reject(new Error('The server did not answer')));
      const limit = setTimeout(cut, attemptLimitMs(attempt));
      cutAttempt = cut;
      try {
        const answer = await Promise.race([ask(signal), noAnswer]);
        isAnswered.value = true;
        return answer;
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
      await beforeNextTry();
    }
  }

  async function firstPage<Page>(
    answer: Promise<Page>,
    isReached: Readonly<Ref<boolean>>,
    keptOnPhone: () => Promise<{ page: Page } | undefined>,
  ): Promise<FirstPage<Page>> {
    const server = answer.then((page): FirstPage<Page> => ({ from: 'server', page }));
    const phone = reached(isReached, (isOnline): isOnline is false => !isOnline)
      .then(keptOnPhone)
      .catch((error: unknown) => console.warn('Opening what is on this phone failed', error))
      .then((kept): FirstPage<Page> | Promise<FirstPage<Page>> => (kept ? { from: 'phone', ...kept } : server));
    const first = await Promise.race([server, phone]);
    fromPhone ||= first.from === 'phone';
    return first;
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

  return { screen, isAnswered, isOpen: () => opened, isFromPhone: () => fromPhone, untilAnswered, firstPage, tryAgain, open };
}
