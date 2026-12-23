export function pause(ms: number, signal: AbortSignal, endsEarlyOn?: { target: EventTarget; event: string }): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      endsEarlyOn?.target.removeEventListener(endsEarlyOn.event, done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    endsEarlyOn?.target.addEventListener(endsEarlyOn.event, done);
    if (signal.aborted) done();
  });
}

export type Run = { signal: AbortSignal; abort: () => void; end: () => void };

export function runWithin(parent: AbortSignal): Run {
  const run = new AbortController();
  const abort = () => run.abort();
  parent.addEventListener('abort', abort);
  if (parent.aborted) abort();
  return { signal: run.signal, abort, end: () => parent.removeEventListener('abort', abort) };
}

export function unlessAborted<T>(answer: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const giveUp = () => reject(signal.reason as Error);
    signal.addEventListener('abort', giveUp);
    if (signal.aborted) giveUp();
    void answer.then(resolve, reject).finally(() => signal.removeEventListener('abort', giveUp));
  });
}

export function nextCall(subscribe: (listener: () => void) => () => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      unsubscribe();
      signal.removeEventListener('abort', done);
      resolve();
    };
    const unsubscribe = subscribe(done);
    signal.addEventListener('abort', done);
    if (signal.aborted) done();
  });
}

export const ANSWERS_WITHIN_MS = 3_000;
export const SILENT = Symbol('silent');

export const patience = (signal: AbortSignal): Promise<unknown> => pause(ANSWERS_WITHIN_MS, signal);

export async function unlessSilent<T>(answer: Promise<T>, leaving: AbortSignal, silence = patience): Promise<T | typeof SILENT> {
  const wait = runWithin(leaving);
  try {
    return await Promise.race([answer, silence(wait.signal).then((): typeof SILENT => SILENT)]);
  } finally {
    wait.abort();
    wait.end();
  }
}

export const STALLED_AFTER_MS = 30_000;

export type StallGuard = { signal: AbortSignal; moved: () => void; end: () => void };

export function stallGuard(ms: number, parent: AbortSignal): StallGuard {
  const run = runWithin(parent);
  let timer = setTimeout(run.abort, ms);
  return {
    signal: run.signal,
    moved() {
      clearTimeout(timer);
      timer = setTimeout(run.abort, ms);
    },
    end() {
      clearTimeout(timer);
      run.end();
    },
  };
}
