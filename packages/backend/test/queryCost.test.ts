// The worker's two watched queries read a bounded number of documents, however
// many jobs, sessions and rows a big library has (CI run 44448549101: both
// neared Convex's 1 s limit on a loaded runner; reads weren't the cause, and
// this keeps them from becoming one).
import { HOME_ROW_CARDS, QUEUE_COUNT_CAP, SETTINGS_BLOCKLIST_CAP } from '@omnarr/contracts';
import { beforeEach, expect, test } from 'vite-plus/test';

import { api } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { blocklistEntries } from '../convex/api/settings';
import { connectionOf } from '../convex/jellyfin/setup';
import { queueCounts } from '../convex/jobs/queue';
import { HOME_WATCHED_WORKS, playerHome } from '../convex/player/home';
import { playerLibrary } from '../convex/player/library';
import { catalogue, definitionDetail } from '../convex/sites/definitions';
import { seedFile, seedShow, seedUnit, settleUnitStates } from './fakePrepare';
import { countingReads } from './reads';
import { capabilities, seedLibraries, setup, worker, type Backend } from './setup';

const UNFILED_SPECIALS = 30;

let t: Backend;
let sessionId: Id<'workerSessions'>;

beforeEach(async () => {
  t = setup();
  const response = await t.mutation(api.jobs.worker.connect, { ...worker, workerId: 'w1', capabilities });
  if (!response.accepted) throw new Error('not accepted');
  sessionId = response.sessionId;
});

const job = (cls: 'prepare' | 'import' | 'maintenance', status: 'queued' | 'done' | 'leased', i: number) => ({
  class: cls,
  status: status as 'queued' | 'done' | 'leased',
  priority: 1,
  attempt: 0,
  maxAttempts: 2,
  leaseEpoch: 0,
  cancelRequested: false,
  protocolVersion: 1,
  idempotencyKey: `${cls}:${status}:${i}`,
});

/** A big library's queue: thousands of finished jobs, some leased, and more queued than the cap. */
const bigQueue = () =>
  t.run(async (ctx) => {
    for (let i = 0; i < 2000; i++) await ctx.db.insert('jobs', job('prepare', 'done', i));
    for (let i = 0; i < 50; i++) await ctx.db.insert('jobs', job('import', 'leased', i));
    for (let i = 0; i < QUEUE_COUNT_CAP + 50; i++) await ctx.db.insert('jobs', job('prepare', 'queued', i));
    for (let i = 0; i < 3; i++) await ctx.db.insert('jobs', job('maintenance', 'queued', i));
  });

test('the counter sees a full scan, a get and an iterated query', async () => {
  await bigQueue();
  const reads = await t.run(async (ctx) => {
    const { ctx: counted, counter } = countingReads(ctx);
    await counted.db.query('jobs').collect();
    await counted.db.get(sessionId);
    for await (const _ of counted.db.query('workerSessions')) void _;
    return counter.reads;
  });
  expect(reads).toBe(2000 + 50 + QUEUE_COUNT_CAP + 50 + 3 + 1 + 1);
});

test("jobs/queue:queue reads each class's queued jobs up to the cap, and nothing else", async () => {
  await bigQueue();
  const classes = ['prepare', 'import', 'maintenance'] as const;
  const { counts, reads } = await t.run(async (ctx) => {
    const { ctx: counted, counter } = countingReads(ctx);
    return { counts: await queueCounts(counted, [...classes]), reads: counter.reads };
  });
  expect(counts).toEqual([
    { class: 'prepare', count: QUEUE_COUNT_CAP },
    { class: 'import', count: 0 },
    { class: 'maintenance', count: 3 },
  ]);
  // The 2,000 done and 50 leased jobs are never read: the index starts at status queued.
  expect(reads).toBe(QUEUE_COUNT_CAP + 3);
});

test('jellyfin/setup:connection reads the session and the one server row, however many sessions there are', async () => {
  await t.run(async (ctx) => {
    for (let i = 0; i < 500; i++)
      await ctx.db.insert('workerSessions', { workerId: `old-${i}`, accepted: false, protocolVersion: 1, capabilities, connectedAt: 0, lastSeenAt: 0 });
    await ctx.db.insert('jellyfinServer', {
      state: 'ready',
      steps: [],
      locale: { uiCulture: 'en-US', metadataCountry: 'US', metadataLanguage: 'en' },
      apiKey: 'key',
      libraries: [],
      ownerUserId: 'owner',
    });
  });
  const reads = await t.run(async (ctx) => {
    const { ctx: counted, counter } = countingReads(ctx);
    await connectionOf(counted, sessionId);
    return counter.reads;
  });
  expect(reads).toBe(2);
});

test("sites/definitions:list and get don't read the definition files (~1.2 MB of YAML)", async () => {
  await t.run(async (ctx) => {
    for (let i = 0; i < 20; i++) {
      const definitionId = `site${i}`;
      await ctx.db.insert('siteDefinitions', {
        definitionId,
        source: 'upstream',
        sha256: `s${i}`,
        meta: { name: `Site ${i}`, type: 'public', links: [], settings: [], modes: {}, categories: [] },
        support: { ok: true },
        supported: true,
        syncedAt: 0,
      });
      await ctx.db.insert('siteDefinitionFiles', { definitionId, yaml: 'x'.repeat(60_000) });
    }
  });
  const tables = await t.run(async (ctx) => {
    const { ctx: counted, counter } = countingReads(ctx);
    expect(await catalogue(counted, {})).toHaveLength(20);
    expect(await definitionDetail(counted, 'site3')).toMatchObject({ definitionId: 'site3' });
    return counter.tables;
  });
  expect(tables).toEqual({ siteDefinitions: 21 });
});

test('settings.blocklist reads the newest entries up to the cap, and each Work once', async () => {
  const libraries = await seedLibraries(t);
  await t.run(async (ctx) => {
    const works = [];
    for (let w = 0; w < 3; w++)
      works.push(
        await ctx.db.insert('works', {
          libraryId: libraries.series,
          kind: 'series',
          title: `Show ${w}`,
          numberingScheme: 'standard',
          releaseProfileId: libraries.releaseProfileId,
          monitorNewUnits: true,
        }),
      );
    for (let i = 0; i < SETTINGS_BLOCKLIST_CAP + 200; i++)
      await ctx.db.insert('blocklist', { workId: works[i % 3]!, releaseKey: `k${i}`, title: `Release.${i}`, reason: 'missingArticles', protocol: 'usenet' });
  });
  const { entries, tables } = await t.run(async (ctx) => {
    const { ctx: counted, counter } = countingReads(ctx);
    return { entries: await blocklistEntries(counted), tables: counter.tables };
  });
  expect(entries).toHaveLength(SETTINGS_BLOCKLIST_CAP);
  expect(entries[0]!.title).toBe(`Release.${SETTINGS_BLOCKLIST_CAP + 199}`);
  // The counter files a `get` under "get": here, the three Works, each read once.
  expect(tables).toEqual({ blocklist: SETTINGS_BLOCKLIST_CAP, get: 3 });
});

test("player.library reads each Work's Units, the Primary of each Unit not in the target format, one more per Work and per partway row, and only the Viewer's watch states", async () => {
  const libraries = await seedLibraries(t);
  const shows: Id<'units'>[][] = [];
  for (let w = 0; w < 3; w++) {
    const workId = await seedShow(t, libraries, { title: `Show ${w}` });
    for (let special = 1; special <= UNFILED_SPECIALS; special++) await seedUnit(t, workId, special, undefined, 0);
    const units: Id<'units'>[] = [];
    for (let episode = 1; episode <= 20; episode++) {
      const unitId = await seedUnit(t, workId, episode, undefined, 1 + (episode % 2));
      await seedFile(t, { unitIds: [unitId], path: `/data/library/series/Show ${w}/E${episode}.mkv` });
      units.push(unitId);
    }
    shows.push(units);
  }
  await settleUnitStates(t);
  const [watchedShow, partwayShow] = [shows[0]!, shows[1]!];
  await t.run(async (ctx) => {
    await ctx.db.insert('watchStates', { viewerId: 'mara', unitId: watchedShow[0]!, positionSeconds: 0, watched: true, updatedAt: 1 });
    await ctx.db.insert('watchStates', { viewerId: 'mara', unitId: partwayShow[4]!, positionSeconds: 600, watched: false, updatedAt: 2 });
    for (const unitId of shows.flat()) await ctx.db.insert('watchStates', { viewerId: 'kim', unitId, positionSeconds: 0, watched: true, updatedAt: 3 });
  });
  const { cards, tables } = await t.run(async (ctx) => {
    const { ctx: counted, counter } = countingReads(ctx);
    return { cards: await playerLibrary(counted, 'mara', 'series', Date.now()), tables: counter.tables };
  });
  expect(cards.map((card) => [card.title, card.watch, card.kind === 'series' && card.seasons])).toEqual([
    ['Show 0', { watched: false, progress: null }, 3],
    ['Show 1', { watched: false, progress: 600 / 1440 }, 3],
    ['Show 2', { watched: false, progress: null }, 3],
  ]);
  expect(tables).toEqual({
    libraries: 2,
    works: 3,
    units: 3 * (UNFILED_SPECIALS + 20),
    workMetadata: 0,
    watchStates: 2,
    fileVersions: 3 * 20 + 3 + 1,
    get: 3 * 20 + 3 + 1,
  });
});

test('player.home reads the most recent watched Works, the newest playable Units only, and each library row at most 20 Works', async () => {
  const SHOWS = HOME_WATCHED_WORKS + 5;
  const libraries = await seedLibraries(t);
  const firsts: Id<'units'>[] = [];
  for (let w = 0; w < SHOWS; w++) {
    const workId = await seedShow(t, libraries, { title: `Show ${String(w).padStart(2, '0')}` });
    for (let episode = 1; episode <= 2; episode++) {
      const unitId = await seedUnit(t, workId, episode);
      await seedFile(t, { unitIds: [unitId], path: `/data/library/series/Show ${w}/E${episode}.mkv` });
      if (episode === 1) firsts.push(unitId);
    }
  }
  await settleUnitStates(t);
  await t.run(async (ctx) => {
    for (const [i, unitId] of firsts.entries())
      await ctx.db.insert('watchStates', { viewerId: 'mara', unitId, positionSeconds: 0, watched: true, updatedAt: Date.now() - i });
    for (const unitId of firsts) await ctx.db.insert('watchStates', { viewerId: 'kim', unitId, positionSeconds: 0, watched: true, updatedAt: Date.now() });
  });
  const { home, tables } = await t.run(async (ctx) => {
    const { ctx: counted, counter } = countingReads(ctx);
    return { home: await playerHome(counted, 'mara', Date.now()), tables: counter.tables };
  });
  expect(home.nextUp).toHaveLength(HOME_ROW_CARDS);
  expect(home.recentlyAdded).toHaveLength(HOME_ROW_CARDS);
  expect(home.libraries[0]!.works).toHaveLength(HOME_ROW_CARDS);
  const recentlyAddedScanAndCards = 2 * HOME_ROW_CARDS;
  expect(tables).toMatchObject({
    libraries: 2,
    watchStates: SHOWS,
    works: SHOWS,
    units: (HOME_WATCHED_WORKS + HOME_ROW_CARDS + recentlyAddedScanAndCards) * 2,
  });
});
