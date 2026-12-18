import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { api, internal } from '../convex/_generated/api';
import { TMDB_LIMITS } from '../convex/metadata/tmdb';
import { asAdmin, drainPool, IDLE_STEP_MS, seedLibraries, setup, useMetadataFakes } from './setup';

const realSetTimeout = globalThis.setTimeout;
const realTurn = () => new Promise((resolve) => realSetTimeout(resolve, 0));
const DRAIN_HELD_PUMPS = 64;
const STALLED_REAL_TURNS = DRAIN_HELD_PUMPS / 8;
const HOUR = 3_600_000;

type Fetch = typeof globalThis.fetch;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function syncDrainedWith(wrapFetch: (tmdb: Fetch) => Fetch) {
  const t = setup();
  const admin = await asAdmin(t);
  const libraries = await seedLibraries(t);
  useMetadataFakes();
  vi.stubGlobal('fetch', wrapFetch(globalThis.fetch));
  const { workId } = await t.mutation(internal.library.works.insertWork, {
    libraryId: libraries.series,
    releaseProfileId: libraries.releaseProfileId,
    seasons: [1],
    numberingScheme: 'standard',
    work: { kind: 'series', tmdbId: '900001', title: 'Harbour Lights' },
  });
  await admin.mutation(api.api.metadata.syncNow, { workId });
  const before = { fake: Date.now(), real: vi.getRealSystemTime() };
  await drainPool(t, { heldPumps: DRAIN_HELD_PUMPS });
  const { metadata, images } = await t.run(async (ctx) => ({
    metadata: await ctx.db
      .query('workMetadata')
      .withIndex('by_work', (q) => q.eq('workId', workId))
      .unique(),
    images: await ctx.db
      .query('images')
      .withIndex('by_work', (q) => q.eq('workId', workId))
      .collect(),
  }));
  return {
    buildState: metadata?.buildState,
    storedImages: images.length,
    fakeMs: Date.now() - before.fake,
    realMs: vi.getRealSystemTime() - before.real,
  };
}

const firstRequestOnly = (tmdb: Fetch, first: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): Fetch => {
  let requests = 0;
  return (input, init) => (requests++ === 0 ? first(input, init) : tmdb(input, init));
};

const stallRealTurns = async (realTurns: number) => {
  for (let turn = 0; turn < realTurns; turn++) await realTurn();
};

const timedOutStalls: boolean[] = [];

const stallingFor =
  (realTurns: number) =>
  (tmdb: Fetch): Fetch =>
    firstRequestOnly(tmdb, async (input, init) => {
      await stallRealTurns(realTurns);
      timedOutStalls.push(init?.signal?.aborted ?? false);
      return tmdb(input, init);
    });

test('a fetch that stalls longer for real during a drain moves the fake clock no further and is never timed out', async () => {
  const unstalled = await syncDrainedWith(stallingFor(0));
  const stalled = await syncDrainedWith(stallingFor(STALLED_REAL_TURNS));
  const stalledFourTimesAsLong = await syncDrainedWith(stallingFor(4 * STALLED_REAL_TURNS));

  expect(timedOutStalls).toEqual([false, false, false]);
  expect(stalledFourTimesAsLong.buildState).toBe('ready');
  expect(stalled.fakeMs).toBe(unstalled.fakeMs);
  expect(stalledFourTimesAsLong.fakeMs).toBe(unstalled.fakeMs);
  expect(unstalled.fakeMs).toBeLessThan(2 * HOUR);
});

const everyRequestStallingFor =
  (realTurns: number) =>
  (tmdb: Fetch): Fetch =>
  async (input, init) => {
    await stallRealTurns(realTurns);
    return tmdb(input, init);
  };

const BRIEF_STALL_REAL_TURNS = DRAIN_HELD_PUMPS / 16;

test('images fetched and stored while every fetch stalls for real move the fake clock no further', async () => {
  const unstalled = await syncDrainedWith(everyRequestStallingFor(0));
  const stalled = await syncDrainedWith(everyRequestStallingFor(BRIEF_STALL_REAL_TURNS));

  for (const drained of [unstalled, stalled]) {
    expect(drained.buildState).toBe('ready');
    expect(drained.storedImages).toBeGreaterThan(0);
  }
  expect(stalled.fakeMs).toBe(unstalled.fakeMs);
});

test('a fetch that never answers during a drain is timed out by its own abort timer', async () => {
  let abortedAfterFakeMs: number | undefined;
  const hungUntilAborted = (tmdb: Fetch) =>
    firstRequestOnly(tmdb, (_input, init) => {
      const startedAt = Date.now();
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => {
          abortedAfterFakeMs = Date.now() - startedAt;
          reject(init.signal?.reason);
        }),
      );
    });

  const hung = await syncDrainedWith(hungUntilAborted);

  expect(abortedAfterFakeMs).toBe(TMDB_LIMITS.timeoutMs);
  expect(hung.buildState).toBe('ready');
});

const rateLimitedOnceFor = (retryAfter?: string) => (tmdb: Fetch) =>
  firstRequestOnly(tmdb, async () => new Response('{}', { status: 429, headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } }));

test("a function's own fake-timer wait during a drain ends without waiting its length in real time", async () => {
  const limited = await syncDrainedWith(rateLimitedOnceFor());

  expect(limited.buildState).toBe('ready');
  expect(limited.fakeMs).toBeGreaterThanOrEqual(TMDB_LIMITS.retryAfterMs);
  expect(limited.realMs).toBeLessThan(TMDB_LIMITS.retryAfterMs);
});

test('a fake-timer wait longer than an idle step ends at its own length', async () => {
  const retryAfterMs = 4 * IDLE_STEP_MS;
  const limited = await syncDrainedWith(rateLimitedOnceFor(String(retryAfterMs / 1000)));

  expect(limited.buildState).toBe('ready');
  expect(limited.fakeMs).toBeGreaterThanOrEqual(retryAfterMs);
  expect(limited.realMs).toBeLessThan(TMDB_LIMITS.retryAfterMs);
});
