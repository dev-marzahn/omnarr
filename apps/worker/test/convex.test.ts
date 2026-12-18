// The worker's Convex adapter (convex.ts): the parts that aren't a plain call.
import * as fc from 'fast-check';
import { describe, expect, test, vi } from 'vite-plus/test';

import { resilientWatch, uploadUrlFor } from '../src/convex.ts';

// CI run 44448549101: a subscribed query that hit Convex's 1 s function limit was thrown from the client's
// WebSocket handler, since no onError was given, and the uncaught error ended the worker process.
describe('resilientWatch', () => {
  type Sub = { onValue: (value: number) => void; onError: (error: Error) => void; closed: boolean };
  const fakeQuery = () => {
    const subs: Sub[] = [];
    const subscribe = (onValue: (value: number) => void, onError: (error: Error) => void) => {
      const sub = { onValue, onError, closed: false };
      subs.push(sub);
      return () => void (sub.closed = true);
    };
    return { subs, subscribe };
  };

  test('passes values through', () => {
    const q = fakeQuery();
    const seen: number[] = [];
    resilientWatch(q.subscribe, (value) => seen.push(value), { retryMs: 1000, log: () => {} });
    q.subs[0]!.onValue(1);
    q.subs[0]!.onValue(2);
    expect(seen).toEqual([1, 2]);
  });

  test('a query error is logged, not thrown, and the query is subscribed to again after retryMs', () => {
    vi.useFakeTimers();
    try {
      const q = fakeQuery();
      const seen: number[] = [];
      const logged: string[] = [];
      resilientWatch(q.subscribe, (value) => seen.push(value), { retryMs: 1000, log: (line) => logged.push(line), name: 'jobs/queue:queue' });
      expect(() => q.subs[0]!.onError(new Error('Function execution timed out (maximum duration: 1s)'))).not.toThrow();
      expect(logged).toEqual(['watch jobs/queue:queue failed, again in 1 s: Function execution timed out (maximum duration: 1s)']);
      expect(q.subs[0]!.closed).toBe(true);
      expect(q.subs).toHaveLength(1);
      vi.advanceTimersByTime(1000);
      expect(q.subs).toHaveLength(2);
      q.subs[1]!.onValue(3);
      expect(seen).toEqual([3]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('unwatching stops it, also during the wait before subscribing again', () => {
    vi.useFakeTimers();
    try {
      const q = fakeQuery();
      const unwatch = resilientWatch(q.subscribe, () => {}, { retryMs: 1000, log: () => {} });
      q.subs[0]!.onError(new Error('x'));
      unwatch();
      vi.advanceTimersByTime(5000);
      expect(q.subs).toHaveLength(1);
      const q2 = fakeQuery();
      const unwatch2 = resilientWatch(q2.subscribe, () => {}, { retryMs: 1000, log: () => {} });
      unwatch2();
      expect(q2.subs[0]!.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('uploadUrlFor', () => {
  test('rewrites any relative or absolute upload URL onto the Convex base origin while keeping path and query', async () => {
    const baseOrigin = fc.constantFrom('http://backend:3210', 'https://convex.example', 'http://10.0.0.5:3210');
    const inputOrigin = fc.constantFrom('', 'http://127.0.0.1:3210', 'https://public.example', 'https://convex.example');
    const token = fc.stringMatching(/^[a-zA-Z0-9_%+-]{1,16}$/);
    await fc.assert(
      fc.property(baseOrigin, inputOrigin, token, (base, origin, tok) => {
        const pathAndQuery = `/api/storage/upload?token=${tok}`;
        expect(uploadUrlFor(`${origin}${pathAndQuery}`, base)).toBe(`${base}${pathAndQuery}`);
      }),
      { numRuns: 30 },
    );
  });
});
