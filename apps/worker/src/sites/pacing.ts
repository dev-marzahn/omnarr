import { definitionIntervalMs, type ReservePacingResponse } from '@omnarr/contracts';

import { sleep, type Sleep } from '../runtime/timeout.ts';
import { PacedSkip, type Pace } from './http.ts';

export type ReserveSlot = () => Promise<ReservePacingResponse>;

export type SitePace = (indexerId: string, requestDelaySec: number | undefined) => Pace;

export type PacingClock = { now?: () => number; sleep?: Sleep };

type SiteQueue = { tail: Promise<void>; lastEndedAt: number; readyAt: number; pending: number };

const createQueue = (): SiteQueue => ({
  tail: Promise.resolve(),
  lastEndedAt: Number.NEGATIVE_INFINITY,
  readyAt: Number.NEGATIVE_INFINITY,
  pending: 0,
});

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export class SitePacing {
  private readonly queues = new Map<string, SiteQueue>();
  private readonly now: () => number;
  private readonly wait: Sleep;

  public constructor(
    private readonly minIntervalMs: number,
    clock: PacingClock = {},
  ) {
    this.now = clock.now ?? (() => performance.now());
    this.wait = clock.sleep ?? sleep;
  }

  public forJob(reserve: ReserveSlot, signal: AbortSignal): SitePace {
    return (indexerId, requestDelaySec) => async (send) => {
      signal.throwIfAborted();
      const slot = await reserve();
      if ('skip' in slot) throw new PacedSkip();
      if (slot.waitMs > 0) await this.waitUntil(this.now() + slot.waitMs, signal);
      else signal.throwIfAborted();
      const queue = this.queueFor(indexerId);
      return await this.afterPreviousEnded(queue, definitionIntervalMs(requestDelaySec, this.minIntervalMs), signal, send);
    };
  }

  public forDraft(signal: AbortSignal): SitePace {
    const queue = createQueue();
    return (_indexerId, requestDelaySec) => (send) => this.afterPreviousEnded(queue, definitionIntervalMs(requestDelaySec, this.minIntervalMs), signal, send);
  }

  private queueFor(indexerId: string): SiteQueue {
    this.prune();
    let queue = this.queues.get(indexerId);
    if (!queue) {
      queue = createQueue();
      this.queues.set(indexerId, queue);
    }
    return queue;
  }

  private prune(): void {
    const current = this.now();
    for (const [indexerId, queue] of this.queues) {
      if (queue.pending === 0 && queue.readyAt <= current) this.queues.delete(indexerId);
    }
  }

  private async waitUntil(deadline: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    for (;;) {
      const remaining = deadline - this.now();
      if (remaining <= 0) return;
      await this.wait(Math.ceil(remaining), signal);
    }
  }

  private async afterPreviousEnded<T>(queue: SiteQueue, intervalMs: number, signal: AbortSignal, send: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const turn = queue.tail;
    const done = Promise.withResolvers<void>();
    queue.tail = done.promise;
    queue.pending++;

    try {
      await awaitWithAbort(turn, signal);
      await this.waitUntil(queue.lastEndedAt + intervalMs, signal);
      try {
        return await send();
      } finally {
        const endedAt = this.now();
        queue.lastEndedAt = endedAt;
        queue.readyAt = endedAt + intervalMs;
      }
    } finally {
      queue.pending--;
      done.resolve(turn);
    }
  }
}
