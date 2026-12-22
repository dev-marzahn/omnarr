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
