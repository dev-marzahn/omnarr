import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { nextSyncAt } from '../../convex/metadata/schedule';
import { asAdmin, drainPool, seedLibraries, setup, useMetadataFakes, type Backend, type FakeRequests, type Libraries } from '../setup';

const DAY = 86_400_000;
const timestamp = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 0, 1) });

describe('nextSyncAt', () => {
  test('an active series (Returning Series, In Production, Planned) syncs daily', async () => {
    await fc.assert(
      fc.property(fc.constantFrom('Returning Series', 'In Production', 'Planned'), timestamp, (tmdbStatus, now) => {
        expect(nextSyncAt({ kind: 'series', tmdbStatus }, [], now)).toBe(now + DAY);
      }),
    );
  });

  test('an ended series syncs daily only while a Unit airs within 30 days', async () => {
    await fc.assert(
      fc.property(timestamp, fc.integer({ min: 0, max: 30 }), (now, daysAhead) => {
        expect(nextSyncAt({ kind: 'series', tmdbStatus: 'Ended' }, [{ airDateUtc: now + daysAhead * DAY }], now)).toBe(now + DAY);
      }),
    );
    await fc.assert(
      fc.property(timestamp, fc.integer({ min: 31, max: 365 }), fc.integer({ min: 1, max: 365 }), (now, farAhead, daysAgo) => {
        expect(nextSyncAt({ kind: 'series', tmdbStatus: 'Ended' }, [{ airDateUtc: now + farAhead * DAY }, { airDateUtc: now - daysAgo * DAY }], now)).toBe(
          now + 30 * DAY,
        );
      }),
    );
  });

  test('a movie syncs daily until 180 days after its date, then every 30 days', async () => {
    await fc.assert(
      fc.property(timestamp, fc.integer({ min: -365, max: 179 }), (now, daysAgo) => {
        expect(nextSyncAt({ kind: 'movie', tmdbStatus: 'Released' }, [{ airDateUtc: now - daysAgo * DAY }], now)).toBe(now + DAY);
      }),
    );
    await fc.assert(
      fc.property(timestamp, fc.integer({ min: 180, max: 3650 }), (now, daysAgo) => {
        expect(nextSyncAt({ kind: 'movie', tmdbStatus: 'Released' }, [{ airDateUtc: now - daysAgo * DAY }], now)).toBe(now + 30 * DAY);
      }),
    );
  });

  test('a movie without a date syncs daily', async () => {
    await fc.assert(
      fc.property(timestamp, (now) => {
        expect(nextSyncAt({ kind: 'movie' }, [{}], now)).toBe(now + DAY);
      }),
    );
  });

  test('nothing waits longer than 30 days (TMDB terms)', async () => {
    await fc.assert(
      fc.property(fc.constantFrom('Canceled', undefined), timestamp, (tmdbStatus, now) => {
        expect(nextSyncAt({ kind: 'series', tmdbStatus }, [], now)).toBe(now + 30 * DAY);
      }),
    );
  });
});

describe('metadata.tick and metadataPool', () => {
  let t: Backend;
  let admin: Awaited<ReturnType<typeof asAdmin>>;
  let libraries: Libraries;
  let requests: FakeRequests;

  beforeEach(async () => {
    vi.useFakeTimers();
    t = setup();
    admin = await asAdmin(t);
    libraries = await seedLibraries(t);
    requests = useMetadataFakes();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const subscribe = () =>
    admin.action(api.api.library.subscribe, {
      tmdbId: '900001',
      kind: 'series',
      libraryId: libraries.series,
      releaseProfileId: libraries.releaseProfileId,
      seasons: [1],
    });
  const insertBuilding = () =>
    t.mutation(internal.library.works.insertWork, {
      libraryId: libraries.series,
      releaseProfileId: libraries.releaseProfileId,
      seasons: [1, 2],
      numberingScheme: 'standard',
      work: { kind: 'series', tmdbId: '900001', title: 'Harbour Lights' },
    });
  const metadataOf = (workId: Id<'works'>) =>
    t.run((ctx) =>
      ctx.db
        .query('workMetadata')
        .withIndex('by_work', (q) => q.eq('workId', workId))
        .unique(),
    );
  const makeDue = (workId: Id<'works'>) =>
    t.run(async (ctx) => {
      const row = await ctx.db
        .query('workMetadata')
        .withIndex('by_work', (q) => q.eq('workId', workId))
        .unique();
      await ctx.db.patch(row!._id, { nextSyncAt: Date.now() - 1 });
    });
  const detailCalls = () => requests.filter((url) => url.pathname === '/3/tv/900001').length;
  const runPool = () => drainPool(t);

  test('creates the settings row and a row per mapping source on its first run', async () => {
    await t.mutation(internal.metadata.schedule.tick, {});
    const { settings, sources } = await t.run(async (ctx) => ({
      settings: await ctx.db.query('metadataSettings').collect(),
      sources: (await ctx.db.query('mappingSourceState').collect()).map((row) => row.source).sort(),
    }));
    expect(settings).toEqual([expect.objectContaining({ language: 'en-US' })]);
    expect(sources).toEqual(['animeLists', 'sceneMapping', 'xem', 'xemNames']);
  });

  test('a new Work waits an hour before its first sync', async () => {
    const before = Date.now();
    const { workId } = await insertBuilding();
    const wait = (await metadataOf(workId))!.nextSyncAt - before;
    expect(wait).toBeGreaterThanOrEqual(60 * 60 * 1000);
    expect(wait).toBeLessThan(61 * 60 * 1000);
  });

  test('enqueues each due Work once, skips one whose sync is in the pool, and clears the mark when it is done', async () => {
    const { workId } = await subscribe();
    await t.mutation(internal.metadata.schedule.tick, {});
    await runPool();
    await makeDue(workId);
    const before = detailCalls();
    await t.mutation(internal.metadata.schedule.tick, {});
    const syncWorkId = (await metadataOf(workId))!.syncWorkId;
    expect(syncWorkId).toEqual(expect.any(String));
    await t.mutation(internal.metadata.schedule.tick, {});
    expect((await metadataOf(workId))!.syncWorkId).toBe(syncWorkId);
    const tickAt = Date.now();
    await runPool();
    expect(detailCalls() - before).toBe(1);
    const after = (await metadataOf(workId))!;
    expect(after.syncWorkId).toBeUndefined();
    expect(after.nextSyncAt).toBeGreaterThanOrEqual(tickAt + DAY);
  });

  test('leaves a Work that is not due alone', async () => {
    const { workId } = await subscribe();
    await t.mutation(internal.metadata.schedule.tick, {});
    expect((await metadataOf(workId))!.syncWorkId).toBeUndefined();
  });

  test('a sync that fails every attempt leaves a never-written Work "failed", and its next sync time as it was', async () => {
    const { workId } = await insertBuilding();
    const { nextSyncAt: due } = (await metadataOf(workId))!;
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await admin.mutation(api.api.metadata.syncNow, { workId });
    await runPool();
    const after = (await metadataOf(workId))!;
    expect(after).toMatchObject({ buildState: 'failed', nextSyncAt: due });
    expect(after.syncWorkId).toBeUndefined();
  });

  test('"Try again" (syncNow) writes the Units of a failed first write, once at a time', async () => {
    const { workId } = await insertBuilding();
    expect(await admin.mutation(api.api.metadata.syncNow, { workId })).toBe(true);
    expect(await admin.mutation(api.api.metadata.syncNow, { workId })).toBe(false);
    await runPool();
    expect(await metadataOf(workId)).toMatchObject({ buildState: 'ready' });
    expect((await admin.query(api.api.library.detail, { workId }))!.units).toHaveLength(13);
  });
});
