import type { OfflineMark, OfflinePosition } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { endSessions } from '../convex/lib/authAccounts';
import { seedFile, seedShow, seedUnit, settleUnitStates } from './fakePrepare';
import { asAdmin, seedLibraries, setup, signedIn, type Backend } from './setup';

const NOW = Date.UTC(2026, 5, 1, 12);
const MINUTE_MS = 60_000;
const minutesAgo = (minutes: number) => NOW - minutes * MINUTE_MS;
const IN_AN_HOUR = NOW + 60 * MINUTE_MS;

let t: Backend;
let pilot: Id<'units'>;
let workId: Id<'works'>;
let mara: Awaited<ReturnType<typeof signedIn>>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: minutesAgo(60) });
  t = setup();
  workId = await seedShow(t, await seedLibraries(t));
  pilot = await seedUnit(t, workId, 1, 'Pilot');
  await seedFile(t, { unitIds: [pilot] });
  await settleUnitStates(t);
  mara = await signedIn(t, 'viewer', 'mara');
});

afterEach(() => vi.useRealTimers());

type Entry = Omit<OfflinePosition, 'unitId'> | Omit<OfflineMark, 'unitId'>;

const sync = (...entries: Entry[]) => mara.as.mutation(api.api.player.saveOfflineWatch, { entries: entries.map((entry) => ({ unitId: pilot, ...entry })) });
const online = {
  stopAt: (seconds: number) => mara.as.mutation(api.api.player.savePosition, { unitId: pilot, seconds }),
  mark: (watched: boolean) => mara.as.mutation(api.api.player.setWatched, { unitId: pilot, watched }),
};
const watchOf = async (viewer = mara) => (await viewer.as.query(api.api.player.unit, { unitId: pilot }))!.watch;
const watchRows = () => t.run((ctx) => ctx.db.query('watchStates').collect());

describe('Watch state recorded offline', () => {
  const recorded: { what: string; entry: { seconds: number } | { watched: boolean }; watch: Awaited<ReturnType<typeof watchOf>> }[] = [
    { what: 'a position', entry: { seconds: 600 }, watch: { watched: false, resumeSeconds: 600 } },
    { what: 'a watched mark', entry: { watched: true }, watch: { watched: true, resumeSeconds: null } },
    { what: 'an unwatched mark', entry: { watched: false }, watch: { watched: false, resumeSeconds: null } },
  ];

  test.each(recorded)("$what newer than the server's replaces it, and an older one changes nothing", async ({ entry, watch }) => {
    vi.setSystemTime(minutesAgo(30));
    await online.stopAt(300);
    const before = await watchRows();
    vi.setSystemTime(NOW);

    expect(await sync({ ...entry, at: minutesAgo(31) })).toEqual(['keptServer']);
    expect(await watchRows()).toEqual(before);

    expect(await sync({ ...entry, at: minutesAgo(29) })).toEqual(['saved']);
    expect(await watchOf()).toEqual(watch);
  });

  test('a position on a title marked watched leaves it watched', async () => {
    vi.setSystemTime(minutesAgo(30));
    await online.mark(true);
    vi.setSystemTime(NOW);
    await sync({ seconds: 600, at: minutesAgo(10) });
    expect(await watchOf()).toEqual({ watched: true, resumeSeconds: 600 });
  });

  test('entries of one title merge in the order they were recorded, and each is answered in the place it was sent', async () => {
    vi.setSystemTime(minutesAgo(15));
    await online.stopAt(300);
    vi.setSystemTime(NOW);
    const answered = await sync({ seconds: 600, at: minutesAgo(5) }, { seconds: 100, at: minutesAgo(20) }, { watched: true, at: minutesAgo(10) });
    expect(answered).toEqual(['saved', 'keptServer', 'saved']);
    expect(await watchOf()).toEqual({ watched: true, resumeSeconds: 600 });
  });

  test('the same entries sent again change nothing', async () => {
    vi.setSystemTime(NOW);
    const entries = [
      { watched: true, at: minutesAgo(20) },
      { seconds: 600, at: minutesAgo(10) },
    ];
    await sync(...entries);
    const before = await watchRows();
    vi.setSystemTime(NOW + MINUTE_MS);
    expect(await sync(...entries)).toEqual(['keptServer', 'keptServer']);
    expect(await watchRows()).toEqual(before);
  });

  test('a time in the future counts as now: any later play wins, by a right clock or the same wrong one', async () => {
    vi.setSystemTime(NOW);
    await sync({ seconds: 600, at: IN_AN_HOUR });
    expect(await watchRows()).toMatchObject([{ positionSeconds: 600, updatedAt: NOW }]);

    vi.setSystemTime(NOW + 2 * MINUTE_MS);
    expect(await sync({ seconds: 700, at: NOW + MINUTE_MS })).toEqual(['saved']);
    expect(await sync({ seconds: 800, at: IN_AN_HOUR + MINUTE_MS })).toEqual(['saved']);
    vi.setSystemTime(NOW + 3 * MINUTE_MS);
    await online.stopAt(900);
    expect(await watchOf()).toEqual({ watched: false, resumeSeconds: 900 });
  });

  test('entries of a clock that runs ahead merge in order, and sent again they undo no play in between', async () => {
    vi.setSystemTime(NOW);
    const entries = [
      { watched: true, at: IN_AN_HOUR },
      { watched: false, at: IN_AN_HOUR + 1 },
      { seconds: 600, at: IN_AN_HOUR + 2 },
    ];
    expect(await sync(...entries)).toEqual(['saved', 'saved', 'saved']);
    expect(await watchOf()).toEqual({ watched: false, resumeSeconds: 600 });

    vi.setSystemTime(NOW + MINUTE_MS);
    await online.stopAt(900);
    const before = await watchRows();
    for (const resentAt of [NOW + 2 * MINUTE_MS, IN_AN_HOUR + MINUTE_MS]) {
      vi.setSystemTime(resentAt);
      expect(await sync(...entries)).toEqual(['keptServer', 'keptServer', 'keptServer']);
      expect(await watchRows()).toEqual(before);
    }
  });

  test('a title whose file is gone takes it, and one no longer in the library is skipped', async () => {
    vi.setSystemTime(NOW);
    const fileGone = await seedUnit(t, workId, 2);
    const { fileId } = await seedFile(t, { unitIds: [fileGone], path: '/data/library/series/Show/gone.mkv', inode: '2049:200' });
    await t.run((ctx) => ctx.db.patch(fileId, { missingSince: NOW }));
    const removed = await seedUnit(t, workId, 3);
    await t.run((ctx) => ctx.db.delete(removed));

    const at = minutesAgo(5);
    const answered = await mara.as.mutation(api.api.player.saveOfflineWatch, {
      entries: [
        { unitId: removed, watched: true, at },
        { unitId: fileGone, seconds: 600, at },
        { unitId: pilot, watched: true, at },
      ],
    });
    expect(answered).toEqual(['notInLibrary', 'saved', 'saved']);
    expect(await watchRows()).toMatchObject([
      { unitId: fileGone, positionSeconds: 600, watched: false },
      { unitId: pilot, watched: true },
    ]);
  });

  test("a Viewer writes only their own, and a caller that isn't signed in is refused", async () => {
    vi.setSystemTime(NOW);
    const kim = await signedIn(t, 'viewer', 'kim');
    await sync({ watched: true, at: minutesAgo(5) });
    expect(await watchOf(kim)).toEqual({ watched: false, resumeSeconds: null });

    const entries = [{ unitId: pilot, watched: false, at: NOW }];
    await expect(t.mutation(api.api.player.saveOfflineWatch, { entries })).rejects.toThrow(/unauthorized/);
    const forMara = [{ ...entries[0]!, viewerId: mara.id }];
    await expect(kim.as.mutation(api.api.player.saveOfflineWatch, { entries: forMara })).rejects.toThrow();
    expect(await watchOf()).toEqual({ watched: true, resumeSeconds: null });
  });
});

describe('which accounts were deleted', () => {
  test('names only a deleted account, to anyone who asks: not one signed out, nor an id that is no account', async () => {
    const [kim, noa] = await Promise.all([signedIn(t, 'viewer', 'kim'), signedIn(t, 'viewer', 'noa')]);
    const admin = await asAdmin(t);
    await t.run(async (ctx) => {
      await ctx.db.insert('settings', { firstRun: { step: 'done' }, adminUserId: 'admin' });
      await endSessions(ctx, noa.id);
    });
    await admin.mutation(api.api.viewers.remove, { id: mara.id });

    const viewerIds = [kim.id, mara.id, noa.id, pilot, 'not an id'];
    for (const caller of [t, kim.as, mara.as]) expect(await caller.query(api.api.player.deletedAccounts, { viewerIds })).toEqual([mara.id]);
  });

  test('a server still in its first setup calls none deleted', async () => {
    const admin = await asAdmin(t);
    await admin.mutation(api.api.viewers.remove, { id: mara.id });
    expect(await t.query(api.api.player.deletedAccounts, { viewerIds: [mara.id] })).toEqual([]);
    const settingsId = await t.run((ctx) => ctx.db.insert('settings', { firstRun: { step: 'account' } }));
    expect(await t.query(api.api.player.deletedAccounts, { viewerIds: [mara.id] })).toEqual([]);
    await t.run((ctx) => ctx.db.patch(settingsId, { adminUserId: 'admin', firstRun: { step: 'address' } }));
    expect(await t.query(api.api.player.deletedAccounts, { viewerIds: [mara.id] })).toEqual([]);
  });
});
