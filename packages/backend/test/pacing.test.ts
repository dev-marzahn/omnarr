// The pacing slot one site indexer's requests share.
import * as fc from 'fast-check';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { api, internal } from '../convex/_generated/api';
import { MAX_PACING_WAIT_MS, paced } from '../convex/indexers/pacing';
import { asAdmin, seedIndexer, setup, type Backend } from './setup';

let t: Backend;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 10, 19, 12, 0));
  t = setup();
});
afterEach(() => vi.useRealTimers());

const pacingRows = () => t.run((ctx) => ctx.db.query('indexerPacing').collect());

/** The wait, in whole intervals: convex-test's clock moves a millisecond or so between calls. */
const slots = (reservation: { waitMs: number } | { skip: true }, intervalMs: number) =>
  'skip' in reservation ? 'skip' : Math.round(reservation.waitMs / intervalMs);

test('reservations get slots one interval apart up to longestWaitMs, skip beyond it without writing, and reset once slots pass', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 5_000, max: 120_000 }), fc.integer({ min: 2, max: 6 }), async (intervalMs, count) => {
      const indexerId = await seedIndexer(t, { kind: 'nyaa' });
      const reserve = async () =>
        slots(await t.mutation(internal.indexers.pacing.reserve, { indexerId, intervalMs, longestWaitMs: MAX_PACING_WAIT_MS }), intervalMs);
      const firstTwo = (await Promise.all([reserve(), reserve()])).sort((a, b) => String(a).localeCompare(String(b)));
      expect(firstTwo).toEqual([0, 1]);
      for (let i = 2; i < count; i++) {
        const before = await pacingRows();
        const result = await reserve();
        if (i * intervalMs > MAX_PACING_WAIT_MS) {
          expect(result).toBe('skip');
          expect(await pacingRows()).toEqual(before);
        } else {
          expect(result).toBe(i);
        }
      }
      vi.advanceTimersByTime(MAX_PACING_WAIT_MS + intervalMs);
      expect(await reserve()).toBe(0);
    }),
    {
      numRuns: 10,
      examples: [
        [5_000, 3],
        [100_000, 5],
      ],
    },
  );
});

test('a reservation that keeps losing write conflicts gives up as a skip once its longest wait is over', async () => {
  const indexerId = await seedIndexer(t, { kind: 'nyaa' });
  const startedAt = Date.now();
  const alwaysLosing = {
    runMutation: async () => {
      vi.advanceTimersByTime(60_000);
      throw new Error('Documents read from or written to the "indexerPacing" table changed while this mutation was being run and on every subsequent retry.');
    },
  };
  expect(await paced(alwaysLosing, indexerId, 5_000, MAX_PACING_WAIT_MS)).toBe('skip');
  expect(Date.now() - startedAt).toBeLessThanOrEqual(MAX_PACING_WAIT_MS + 60_000);
});

test('removing an indexer deletes its pacing row', async () => {
  const indexerId = await seedIndexer(t, { kind: 'nyaa' });
  const other = await seedIndexer(t, { kind: 'nyaa', host: 'other.fake' });
  await t.mutation(internal.indexers.pacing.reserve, { indexerId, intervalMs: 5_000, longestWaitMs: MAX_PACING_WAIT_MS });
  await t.mutation(internal.indexers.pacing.reserve, { indexerId: other, intervalMs: 5_000, longestWaitMs: MAX_PACING_WAIT_MS });
  const admin = await asAdmin(t);
  await admin.mutation(api.api.indexers.remove, { id: indexerId });
  expect((await pacingRows()).map((row) => row.indexerId)).toEqual([other]);
});
