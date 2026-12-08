import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test } from 'vite-plus/test';

import { watchImportHandler } from '../src/watchImport/handler.ts';
import { inspectJellyfinDb, parseJellyfinDate, readJellyfinWatchItems } from '../src/watchImport/jellyfinDb.ts';
import { FakeBackend } from './fakeBackend.ts';

const FIXTURE_DB = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'jellyfin-12.4.db');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeConfigWithFixture(): { configDir: string; dataDir: string; dbPath: string } {
  const configDir = makeTempDir('jf-config-');
  const dataDir = join(configDir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, 'jellyfin.db');
  copyFileSync(FIXTURE_DB, dbPath);
  return { configDir, dataDir, dbPath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      chmodSync(dir, 0o755);
      const dataDir = join(dir, 'data');
      chmodSync(dataDir, 0o755);
      chmodSync(join(dataDir, 'jellyfin.db'), 0o644);
    } catch {
      void 0;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('watchImport worker reader and handler', () => {
  test('fixture is a real Jellyfin 12.4 database and reading in a writable directory creates no sidecars or writes', () => {
    const { configDir, dataDir, dbPath } = makeConfigWithFixture();
    const checkDb = new DatabaseSync(`file:${encodeURI(dbPath)}?mode=ro&immutable=1`, { readOnly: true });
    const tables = checkDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    checkDb.close();
    expect(tables.length).toBeGreaterThan(20);

    const beforeFiles = readdirSync(dataDir).sort();
    const beforeStat = statSync(dbPath);

    const inspected = inspectJellyfinDb(configDir);
    expect(inspected.outcome).toBe('ready');
    const read = readJellyfinWatchItems(configDir, { 'jf-anna': 'v-anna' }, () => false);
    expect(read.outcome).toBe('ok');

    expect(readdirSync(dataDir).sort()).toEqual(beforeFiles);
    const afterStat = statSync(dbPath);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
    expect(afterStat.size).toBe(beforeStat.size);
  });

  test('inspects Jellyfin 12.4 fixture in a read-only directory and never writes to the volume', async () => {
    const { configDir, dataDir, dbPath } = makeConfigWithFixture();
    const beforeFiles = readdirSync(dataDir).sort();
    const beforeStat = statSync(dbPath);

    chmodSync(dbPath, 0o444);
    chmodSync(dataDir, 0o555);
    chmodSync(configDir, 0o555);

    const inspected = inspectJellyfinDb(configDir);
    expect(inspected.outcome).toBe('ready');
    if (inspected.outcome !== 'ready') throw new Error('expected ready');
    expect(inspected.lastModifiedAt).toBe(Math.floor(beforeStat.mtimeMs));
    expect(inspected.users).toEqual([
      { id: 'jf-anna', username: 'Anna', isAdmin: false, resumeCount: 2, watchedCount: 3 },
      { id: 'jf-ben', username: 'Ben', isAdmin: false, resumeCount: 2, watchedCount: 0 },
      { id: 'jf-empty', username: 'EmptyUser', isAdmin: false, resumeCount: 0, watchedCount: 0 },
      { id: 'jf-admin', username: 'Owner', isAdmin: true, resumeCount: 1, watchedCount: 1 },
    ]);

    const backend = new FakeBackend();
    const jobId = 'job-1' as never;
    backend.jobs.push({
      jobId,
      class: 'watchImport',
      status: 'leased',
      leaseEpoch: 1,
      payload: { class: 'watchImport', action: 'import', mapping: { 'jf-anna': 'v-anna', 'jf-admin': 'v-admin' } },
    });
    const handler = watchImportHandler({
      configDir,
      backend,
      fileExists: () => false,
    });
    const progressValues: number[] = [];
    const result = await handler(
      {
        jobId,
        class: 'watchImport',
        leaseEpoch: 1,
        payload: { class: 'watchImport', action: 'import', mapping: { 'jf-anna': 'v-anna', 'jf-admin': 'v-admin' } },
      },
      { signal: new AbortController().signal, progress: (fraction) => void progressValues.push(fraction) },
    );

    expect(result).toEqual({ class: 'watchImport', action: 'import', result: { outcome: 'done', total: 6 } });
    expect(backend.watchImportBatches).toHaveLength(1);
    expect(backend.watchImportBatches[0]!.items).toHaveLength(6);
    expect(progressValues).toEqual([1]);

    expect(readdirSync(dataDir).sort()).toEqual(beforeFiles);
    const afterStat = statSync(dbPath);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
    expect(afterStat.size).toBe(beforeStat.size);
  });

  test('merges two Jellyfin users mapped to one Viewer by newer-wins regardless of mapping order', () => {
    const { configDir } = makeConfigWithFixture();
    const first = readJellyfinWatchItems(configDir, { 'jf-anna': 'v-shared', 'jf-ben': 'v-shared' }, () => false);
    const reversed = readJellyfinWatchItems(configDir, { 'jf-ben': 'v-shared', 'jf-anna': 'v-shared' }, () => false);

    expect(first.outcome).toBe('ok');
    expect(reversed.outcome).toBe('ok');
    if (first.outcome !== 'ok' || reversed.outcome !== 'ok') throw new Error('expected ok');

    const byPath = (items: typeof first.items) => new Map(items.map((item) => [item.path, item]));
    const firstMap = byPath(first.items);
    const reversedMap = byPath(reversed.items);

    const ep1Path = '/data/library/series/Harbor Lights/Season 01/Harbor Lights - S01E01.mkv';
    const ep2Path = '/data/library/series/Harbor Lights/Season 01/Harbor Lights - S01E02.mkv';

    expect(firstMap.get(ep1Path)).toMatchObject({
      jellyfinUserId: 'jf-anna',
      watched: true,
      positionSeconds: 300,
      lastPlayedAt: parseJellyfinDate('2026-01-15 18:00:00'),
      tmdbId: '9001',
      tvdbId: '8001',
      imdbId: 'tt9000001',
    });
    expect(reversedMap.get(ep1Path)).toEqual(firstMap.get(ep1Path));

    expect(firstMap.get(ep2Path)).toMatchObject({
      jellyfinUserId: 'jf-ben',
      watched: false,
      positionSeconds: 450,
      lastPlayedAt: parseJellyfinDate('2026-01-16 10:00:00'),
    });
    expect(reversedMap.get(ep2Path)).toEqual(firstMap.get(ep2Path));
  });

  test('returns plain noData or unreadable outcomes without throwing for missing, empty, corrupt, locked, and newer schemas', async () => {
    const backend = new FakeBackend();
    const ctx = { signal: new AbortController().signal, progress: () => {} };

    const missingDir = join(makeTempDir('jf-missing-'), 'does-not-exist');
    const missingHandler = watchImportHandler({ configDir: missingDir, backend, fileExists: () => false });
    expect(
      await missingHandler({ jobId: 'j1' as never, class: 'watchImport', leaseEpoch: 1, payload: { class: 'watchImport', action: 'inspect' } }, ctx),
    ).toEqual({ class: 'watchImport', action: 'inspect', result: { outcome: 'noData' } });
    expect(
      await missingHandler(
        { jobId: 'j2' as never, class: 'watchImport', leaseEpoch: 1, payload: { class: 'watchImport', action: 'import', mapping: { a: 'v1' } } },
        ctx,
      ),
    ).toEqual({ class: 'watchImport', action: 'import', result: { outcome: 'noData' } });

    const emptyVolume = makeTempDir('jf-empty-');
    expect(inspectJellyfinDb(emptyVolume)).toEqual({ outcome: 'noData' });

    const zeroByteDir = makeTempDir('jf-zero-');
    mkdirSync(join(zeroByteDir, 'data'), { recursive: true });
    writeFileSync(join(zeroByteDir, 'data', 'jellyfin.db'), '');
    expect(inspectJellyfinDb(zeroByteDir)).toEqual({ outcome: 'noData' });

    const corruptDir = makeTempDir('jf-corrupt-');
    mkdirSync(join(corruptDir, 'data'), { recursive: true });
    writeFileSync(join(corruptDir, 'data', 'jellyfin.db'), 'not a sqlite file at all');
    const corrupt = inspectJellyfinDb(corruptDir);
    expect(corrupt.outcome).toBe('unreadable');
    if (corrupt.outcome === 'unreadable') expect(corrupt.reason).toMatch(/damaged|valid SQLite/i);

    const { configDir: lockedDir, dbPath: lockedPath } = makeConfigWithFixture();
    const lockHolder = new DatabaseSync(lockedPath);
    lockHolder.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE Users SET Username = Username;');
    try {
      const lockedInspect = inspectJellyfinDb(lockedDir);
      expect(lockedInspect.outcome).toBe('unreadable');
      if (lockedInspect.outcome === 'unreadable') expect(lockedInspect.reason).toMatch(/locked/i);

      const lockedHandler = watchImportHandler({ configDir: lockedDir, backend, fileExists: () => false });
      const lockedImport = await lockedHandler(
        { jobId: 'j3' as never, class: 'watchImport', leaseEpoch: 1, payload: { class: 'watchImport', action: 'import', mapping: { 'jf-anna': 'v1' } } },
        ctx,
      );
      expect(lockedImport).toMatchObject({ class: 'watchImport', action: 'import', result: { outcome: 'unreadable' } });
    } finally {
      lockHolder.exec('ROLLBACK;');
      lockHolder.close();
    }

    const { configDir: newerVersionDir, dbPath: newerVersionPath } = makeConfigWithFixture();
    const bumpDb = new DatabaseSync(newerVersionPath);
    bumpDb.exec('PRAGMA user_version = 1;');
    bumpDb.close();
    const newerVersion = inspectJellyfinDb(newerVersionDir);
    expect(newerVersion.outcome).toBe('unreadable');
    if (newerVersion.outcome === 'unreadable') expect(newerVersion.reason).toMatch(/newer schema/i);

    const missingColDir = makeTempDir('jf-missing-col-');
    mkdirSync(join(missingColDir, 'data'), { recursive: true });
    const badSchemaDb = new DatabaseSync(join(missingColDir, 'data', 'jellyfin.db'));
    badSchemaDb.exec('CREATE TABLE Users (Id TEXT PRIMARY KEY, Username TEXT);');
    badSchemaDb.close();
    const missingCol = inspectJellyfinDb(missingColDir);
    expect(missingCol.outcome).toBe('unreadable');
    if (missingCol.outcome === 'unreadable') expect(missingCol.reason).toMatch(/unsupported or newer schema/i);
  });
});
