import {
  noPreferences,
  OFFLINE_WATCH_ENTRIES_CAP,
  type OfflineWatchEntry,
  type OfflineWatchOutcome,
  type UnitWatch,
  UNKNOWN_TIMELINE,
} from '@omnarr/contracts';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { effectScope, type Ref, ref } from 'vue';

import { offlineDatabase, type OfflineDatabase } from '../lib/offline/database';
import { forgetDeletedViewers } from '../lib/offline/deletedViewers';
import type { OfflineFiles } from '../lib/offline/files';
import { fileNameOf, type OfflineRecord, type UnitId } from '../lib/offline/record';
import { browserRecords } from '../lib/offline/records';
import { type WaitingNow, waitingNow, watchKeeper, type WatchRecords, watchRecords } from '../lib/offline/watch';
import { tokenOf } from '../lib/offline/watchConnection';
import { syncWatch, TRY_AGAIN_MS } from '../lib/offline/watchSync';
import { whileReached } from '../lib/offline/whileReached';
import { copySession, type CopyServer } from '../lib/playerCopy';
import type { PlayerLinks } from '../lib/playerSession';
import { dto, FakeVideo, links } from './fakePlayer';
import { h264, title, unitId } from './offlineFakes';

const ANA = 'ana';
const BEN = 'ben';
const PILOT = unitId('pilot');
const FINALE = unitId('finale');
const HOUR = 3600;
const TIMELINE = { durationSeconds: HOUR, markers: {} };
const NOON = Date.UTC(2026, 0, 1, 12);

const copyOf = (viewerId: string, unit: UnitId): OfflineRecord => ({
  viewerId,
  unitId: unit,
  file: { fileId: 'file', format: h264(720), audio: [], totalBytes: 10, committedBytes: 10 },
  durationSeconds: HOUR,
  markers: {},
  preferences: noPreferences(),
  addedAt: 1,
  finishedAt: 2,
  title: title(unit),
  extrasStored: true,
  startedOver: false,
});

let database: OfflineDatabase;
let watches: WatchRecords;
const stops: (() => void)[] = [];

function openOmnarr() {
  database = offlineDatabase();
  watches = watchRecords(database);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOON });
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  openOmnarr();
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const NOTHING_WAITS: WaitingNow = { withMark: (unit) => unit, isNoneFor: () => true };

function shownWaiting(viewerId: Ref<string>): WaitingNow {
  const scope = effectScope();
  stops.push(() => scope.stop());
  return scope.run(() => waitingNow(viewerId, watches))!;
}

const waitingOf = async (viewerId: string) => (await watches.workFor(viewerId)).entries;
const watchOnPhone = async (viewerId: string, unit = PILOT) => (await browserRecords(database).get({ viewerId, unitId: unit }))?.watch;

const stopAt = (seconds: number, viewerId = ANA, unit = PILOT) => watches.keep({ viewerId, unitId: unit }, { seconds }, TIMELINE);
const mark = (watched: boolean, viewerId = ANA, unit = PILOT) => watches.keep({ viewerId, unitId: unit }, { watched }, UNKNOWN_TIMELINE);

class Server {
  public answers: (entry: OfflineWatchEntry) => OfflineWatchOutcome = () => 'saved';
  public fails = false;
  public silent = false;
  public readonly received: { viewerId: string; entries: OfflineWatchEntry[] }[] = [];
  public readonly savedAsNow: OfflineWatchEntry[] = [];
  readonly #followers = new Map<UnitId, (watch: UnitWatch | undefined) => void>();

  public tells(unit: UnitId, watch: UnitWatch | undefined): void {
    this.#followers.get(unit)?.(watch);
  }

  public follows(unit: UnitId): boolean {
    return this.#followers.has(unit);
  }

  public syncs(viewerId: string): () => void {
    const syncing = new AbortController();
    const stop = () => syncing.abort();
    stops.push(stop);
    void syncWatch(
      viewerId,
      watches,
      (viewer) => ({
        send: (entries) => {
          this.received.push({ viewerId: viewer, entries });
          if (this.silent) return new Promise(() => undefined);
          return this.fails ? Promise.reject(new Error('down')) : Promise.resolve(entries.map(this.answers));
        },
        saveAsNow: (entry) => Promise.resolve(this.savedAsNow.push(entry)),
        follow: (unit, onWatch) => {
          this.#followers.set(unit, onWatch);
          return () => this.#followers.delete(unit);
        },
        close: () => undefined,
      }),
      syncing.signal,
    );
    return stop;
  }

  public get sent(): OfflineWatchEntry[] {
    return this.received.flatMap(({ entries }) => entries);
  }
}

describe('what is watched on a phone', () => {
  test('is there after omnarr is closed: the copy offers its position, and what is unsent still waits', async () => {
    await browserRecords(database).add(copyOf(ANA, PILOT));
    await stopAt(900);
    openOmnarr();
    expect(await watchOnPhone(ANA)).toEqual({ watched: false, resumeSeconds: 900 });
    expect(await waitingOf(ANA)).toEqual([{ unitId: PILOT, seconds: 900, at: NOON }]);
  });

  test('waits as the newest position and the mark before it, and as a mark once it reached the end', async () => {
    await stopAt(100);
    await mark(true);
    await stopAt(200);
    await stopAt(300);
    expect(await waitingOf(ANA)).toMatchObject([{ watched: true }, { seconds: 300 }]);
    await stopAt(HOUR);
    expect(await waitingOf(ANA)).toMatchObject([{ watched: true }]);
    expect(await waitingOf(ANA)).toHaveLength(1);
  });

  test('keeps its order when the clock stands still or is set back', async () => {
    await mark(true);
    vi.setSystemTime(NOON - HOUR * 1000);
    await stopAt(100);
    const [first, second] = await waitingOf(ANA);
    expect(first).toMatchObject({ watched: true });
    expect(second!.at).toBeGreaterThan(first!.at);
  });

  test.each([
    ['fails', () => Promise.reject(new Error('no storage'))],
    ['does not answer', () => new Promise<never>(() => undefined)],
  ])('goes to the server instead when the storage %s', async (_case, keep) => {
    const saveOnServer = vi.fn(() => Promise.resolve());
    const kept = watchKeeper(() => ANA, { ...watches, keep }, NOTHING_WAITS).keep(PILOT, { seconds: 5 }, TIMELINE, saveOnServer);
    await vi.runAllTimersAsync();
    await kept;
    expect(saveOnServer).toHaveBeenCalledOnce();
  });
});

describe('back online', () => {
  test('everything is sent in the order it was made, in calls the server takes, and once', async () => {
    const units = Array.from({ length: OFFLINE_WATCH_ENTRIES_CAP + 5 }, (_, index) => unitId(`unit-${index}`));
    for (const unit of units.toReversed()) {
      vi.setSystemTime(Date.now() + 1000);
      await stopAt(60, ANA, unit);
    }
    const server = new Server();
    const goesOffline = server.syncs(ANA);
    await vi.waitFor(async () => expect(await waitingOf(ANA)).toEqual([]));
    expect(server.sent.map((entry) => entry.unitId)).toEqual(units.toReversed());
    expect(server.received.map(({ entries }) => entries.length)).toEqual([OFFLINE_WATCH_ENTRIES_CAP, 5]);
    goesOffline();
    server.syncs(ANA);
    await stopAt(61, ANA, FINALE);
    await vi.waitFor(() => expect(server.sent.at(-1)).toMatchObject({ unitId: FINALE }));
    expect(server.sent).toHaveLength(units.length + 1);
  });

  test('a failed send keeps everything and is tried again', async () => {
    await stopAt(900);
    const server = new Server();
    server.fails = true;
    server.syncs(ANA);
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    expect(await waitingOf(ANA)).toHaveLength(1);
    server.fails = false;
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(TRY_AGAIN_MS);
      expect(await waitingOf(ANA)).toEqual([]);
    });
  });

  test('a send cut off by the connection keeps the position made meanwhile, which is sent next', async () => {
    await stopAt(900);
    const server = new Server();
    server.silent = true;
    const goesOffline = server.syncs(ANA);
    await vi.waitFor(() => expect(server.received).toHaveLength(1));
    goesOffline();
    vi.setSystemTime(NOON + 1000);
    await stopAt(910);
    server.silent = false;
    server.syncs(ANA);
    await vi.waitFor(async () => expect(await waitingOf(ANA)).toEqual([]));
    expect(server.sent).toEqual([
      { unitId: PILOT, seconds: 900, at: NOON },
      { unitId: PILOT, seconds: 910, at: NOON + 1000 },
    ]);
  });

  test('a title that left the library is dropped, the rest is saved, and its copy still resumes', async () => {
    await browserRecords(database).add(copyOf(ANA, PILOT));
    await stopAt(900);
    await stopAt(300, ANA, FINALE);
    const server = new Server();
    server.answers = (entry) => (entry.unitId === PILOT ? 'notInLibrary' : 'saved');
    server.syncs(ANA);
    await vi.waitFor(async () => expect(await waitingOf(ANA)).toEqual([]));
    expect(server.sent.map((entry) => entry.unitId).toSorted()).toEqual([FINALE, PILOT]);
    expect(await watchOnPhone(ANA)).toEqual({ watched: false, resumeSeconds: 900 });
  });

  test("the server's newer state replaces the copy's, once nothing waits for the title", async () => {
    await browserRecords(database).add(copyOf(ANA, PILOT));
    await stopAt(900);
    vi.setSystemTime(NOON + HOUR * 1000);
    const server = new Server();
    server.silent = true;
    const goesOffline = server.syncs(ANA);
    await vi.waitFor(() => expect(server.follows(PILOT)).toBe(true));
    server.tells(PILOT, { watched: false, resumeSeconds: 2000 });
    await vi.waitFor(() => expect(server.received).toHaveLength(1));
    expect(await watchOnPhone(ANA)).toEqual({ watched: false, resumeSeconds: 900 });
    goesOffline();

    server.silent = false;
    server.answers = () => {
      server.tells(PILOT, { watched: false, resumeSeconds: 2000 });
      return 'keptServer';
    };
    server.syncs(ANA);
    await vi.waitFor(async () => expect(await watchOnPhone(ANA)).toEqual({ watched: false, resumeSeconds: 2000 }));
    expect(server.savedAsNow).toEqual([]);
    server.tells(PILOT, undefined);
    server.tells(PILOT, { watched: true, resumeSeconds: null });
    await vi.waitFor(async () => expect(await watchOnPhone(ANA)).toEqual({ watched: true, resumeSeconds: null }));
  });

  test('a position made without a connection moments before the send never overrides what the server kept', async () => {
    await stopAt(900);
    vi.setSystemTime(NOON + 1000);
    const server = new Server();
    server.answers = () => 'keptServer';
    server.syncs(ANA);
    await vi.waitFor(async () => expect(await waitingOf(ANA)).toEqual([]));
    expect(server.received).toHaveLength(1);
    expect(server.savedAsNow).toEqual([]);
  });

  test('a position made while the server is reached counts though the phone clock runs behind it and the first send failed', async () => {
    const server = new Server();
    server.answers = () => 'keptServer';
    server.fails = true;
    server.syncs(ANA);
    await stopAt(900);
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    server.fails = false;
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(TRY_AGAIN_MS);
      expect(await waitingOf(ANA)).toEqual([]);
    });
    expect(server.savedAsNow).toEqual([{ unitId: PILOT, seconds: 900, at: NOON }]);
  });

  test('a mark that still waits as the page closes counts, and the position after it too', async () => {
    const server = new Server();
    let serverSavedAt = 0;
    server.answers = ({ at }) => (at > serverSavedAt ? 'saved' : 'keptServer');
    const online: PlayerLinks = {
      ...links({ play: dto('/v1/file/a') }).fake,
      savePositionAsPageCloses() {
        serverSavedAt = Date.now();
        return Promise.resolve(undefined);
      },
    };
    const waiting = shownWaiting(ref(ANA));
    const { keep, serverHasAllOf } = watchKeeper(() => ANA, watches, waiting);
    const phone: CopyServer = {
      ...online,
      keepPosition: (seconds, timeline) => keep(PILOT, { seconds }, timeline, () => Promise.resolve()),
      hasAllThatWasKept: () => serverHasAllOf(PILOT),
      reachable: () => true,
      preferences: () => Promise.resolve(undefined),
    };
    const session = copySession(0, phone, () => Promise.resolve(undefined));
    stops.push(() => session.stop());
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('playing');
    await mark(true);
    await vi.waitFor(() => expect(waiting.isNoneFor(PILOT)).toBe(false));
    vi.setSystemTime(NOON + HOUR * 1000);
    video.currentTime = 100;
    void session.saveAsPageCloses();
    await vi.waitFor(async () => expect(await waitingOf(ANA)).toHaveLength(2));
    server.syncs(ANA);
    await vi.waitFor(async () => expect(await waitingOf(ANA)).toEqual([]));
    expect(server.sent.filter((entry) => server.answers(entry) === 'saved')).toMatchObject([{ watched: true }, { seconds: 100 }]);
  });

  test.each([true, false])('a mark (watched: %s) replaces the whole watch state shown while it waits, and no longer than that', async (watched) => {
    const viewerId = ref(ANA);
    const waiting = shownWaiting(viewerId);
    const started = { unitId: PILOT, watch: { watched: !watched, resumeSeconds: 900 } };
    const marked = { unitId: PILOT, watch: { watched, resumeSeconds: null } };
    await mark(watched);
    await stopAt(100);
    await vi.waitFor(() => expect(waiting.withMark(started)).toEqual(marked));
    expect(waiting.withMark({ ...started, unitId: FINALE })).toEqual({ ...started, unitId: FINALE });
    viewerId.value = BEN;
    expect(waiting.withMark(started)).toEqual(started);
    viewerId.value = ANA;
    await vi.waitFor(() => expect(waiting.withMark(started)).toEqual(marked));
    new Server().syncs(ANA);
    await vi.waitFor(() => expect(waiting.isNoneFor(PILOT)).toBe(true));
    expect(waiting.withMark(started)).toEqual(started);
  });
});

describe('two Viewers on one phone', () => {
  test('each has their own state, and what waits is sent only as the one who watched', async () => {
    await browserRecords(database).add(copyOf(ANA, PILOT));
    await browserRecords(database).add(copyOf(BEN, PILOT));
    await stopAt(900);
    await mark(true, BEN);
    const server = new Server();
    server.syncs(BEN);
    await vi.waitFor(async () => expect(await waitingOf(BEN)).toEqual([]));
    expect(server.received).toMatchObject([{ viewerId: BEN, entries: [{ watched: true }] }]);
    expect(await waitingOf(ANA)).toHaveLength(1);
    expect(await watchOnPhone(ANA)).toEqual({ watched: false, resumeSeconds: 900 });
    expect(await watchOnPhone(BEN)).toEqual({ watched: true, resumeSeconds: null });
  });

  test('a player still open when the other signs in keeps saving for the one who opened it, and never as the other', async () => {
    let signedIn = ANA;
    const saveOnServer = vi.fn(() => Promise.resolve());
    const keeper = watchKeeper(() => signedIn, watches, NOTHING_WAITS);
    const withoutStorage = watchKeeper(() => signedIn, { ...watches, keep: () => Promise.reject(new Error('no storage')) }, NOTHING_WAITS);
    expect(keeper.serverHasAllOf(PILOT)).toBe(true);
    signedIn = BEN;
    await keeper.keep(PILOT, { seconds: 900 }, TIMELINE, saveOnServer);
    await withoutStorage.keep(PILOT, { seconds: 910 }, TIMELINE, saveOnServer);
    expect(keeper.serverHasAllOf(PILOT)).toBe(false);
    expect(await waitingOf(ANA)).toMatchObject([{ seconds: 900 }]);
    expect(await waitingOf(BEN)).toEqual([]);
    expect(saveOnServer).not.toHaveBeenCalled();
  });

  test('a session of the other Viewer, or none, signs nothing in as this one', async () => {
    const sessionOf = (viewerId: string) => `header.${btoa(JSON.stringify({ sub: viewerId }))}.signature`;
    expect(await tokenOf(ANA, () => Promise.resolve(sessionOf(ANA)))).toBe(sessionOf(ANA));
    expect(await tokenOf(ANA, () => Promise.resolve(sessionOf(BEN)))).toBeNull();
    expect(await tokenOf(ANA, () => Promise.resolve(undefined))).toBeNull();
    expect(await tokenOf(ANA, () => Promise.reject(new Error('offline')))).toBeNull();
  });
});

describe('a deleted account', () => {
  const stored = new Set<string>();
  const files: OfflineFiles = {
    names: () => Promise.resolve([...stored]),
    read: () => Promise.resolve(undefined),
    remove: (name) => Promise.resolve(void stored.delete(name)),
  };
  const unfinished = (record: OfflineRecord): OfflineRecord => ({ ...record, file: { ...record.file, committedBytes: 4 } });

  beforeEach(async () => {
    stored.clear();
    for (const record of [copyOf(ANA, PILOT), unfinished(copyOf(ANA, FINALE)), copyOf(BEN, PILOT)]) {
      await browserRecords(database).add(record);
      stored.add(fileNameOf(record));
    }
    await browserRecords(database).keepExtras(copyOf(ANA, PILOT), 'file', { subtitles: [] });
    await stopAt(900);
    await stopAt(300, BEN);
  });

  const unitsOf = async (viewerId: string) => (await browserRecords(database).all()).filter((record) => record.viewerId === viewerId).length;

  test("takes its copies, unfinished downloads and unsent watch state along, and nobody else's", async () => {
    await forgetDeletedViewers(database, files, (ids) => Promise.resolve(ids.filter((id) => id === ANA)));
    expect(await unitsOf(ANA)).toBe(0);
    expect(await browserRecords(database).extrasOf(copyOf(ANA, PILOT))).toBeUndefined();
    expect(await waitingOf(ANA)).toEqual([]);
    expect([...stored]).toEqual([fileNameOf(copyOf(BEN, PILOT))]);
    expect(await unitsOf(BEN)).toBe(1);
    expect(await waitingOf(BEN)).toHaveLength(1);
  });

  test('whose file could not be deleted yet loses it the next time', async () => {
    const isAna = (ids: string[]) => Promise.resolve(ids.filter((id) => id === ANA));
    await forgetDeletedViewers(database, { ...files, remove: () => Promise.reject(new Error('open')) }, isAna);
    expect(stored.size).toBe(3);
    await forgetDeletedViewers(database, files, isAna);
    expect([...stored]).toEqual([fileNameOf(copyOf(BEN, PILOT))]);
  });

  test('goes with nobody signed in, also when the server failed to answer and then stayed silent', async () => {
    const answers: ((ids: string[]) => Promise<string[]>)[] = [
      () => Promise.reject(new Error('down')),
      () => new Promise(() => undefined),
      (ids) => Promise.resolve(ids.filter((id) => id === ANA)),
    ];
    const isReached = ref(false);
    const sync = vi.fn(() => Promise.resolve());
    const scope = effectScope();
    stops.push(() => scope.stop());
    scope.run(() => whileReached(isReached, ref(undefined), () => forgetDeletedViewers(database, files, (ids) => answers.shift()!(ids)), sync));
    expect(answers).toHaveLength(3);
    isReached.value = true;
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(TRY_AGAIN_MS);
      expect(await unitsOf(ANA)).toBe(0);
    });
    expect(await unitsOf(BEN)).toBe(1);
    expect(sync).not.toHaveBeenCalled();
  });

  test('is one the server names: an error or an answer without it deletes nothing', async () => {
    await expect(forgetDeletedViewers(database, files, () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    await forgetDeletedViewers(database, files, () => Promise.resolve([]));
    expect(stored.size).toBe(3);
    expect(await unitsOf(ANA)).toBe(2);
    expect(await waitingOf(ANA)).toHaveLength(1);
  });
});

test('copies and unfinished downloads stored by the version before are still there, and take watch state', async () => {
  const before = await new Promise<IDBDatabase>((resolve) => {
    const request = indexedDB.open('omnarr-offline', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('downloads', { keyPath: ['viewerId', 'unitId'] });
      request.result.createObjectStore('extras');
    };
    request.onsuccess = () => resolve(request.result);
  });
  const finished = copyOf(ANA, PILOT);
  const unfinished = { ...copyOf(ANA, FINALE), extrasStored: false };
  await new Promise<void>((resolve) => {
    const transaction = before.transaction(['downloads', 'extras'], 'readwrite');
    transaction.objectStore('downloads').put(finished);
    transaction.objectStore('downloads').put(unfinished);
    transaction.objectStore('extras').put({ subtitles: [] }, [ANA, PILOT]);
    transaction.oncomplete = () => resolve();
  });
  before.close();

  const records = browserRecords(database);
  expect(await records.all()).toEqual([unfinished, finished]);
  expect(await records.extrasOf(finished)).toEqual({ subtitles: [] });
  await stopAt(900);
  expect(await watchOnPhone(ANA)).toEqual({ watched: false, resumeSeconds: 900 });
});
