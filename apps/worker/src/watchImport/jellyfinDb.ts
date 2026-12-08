import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { pickNewerJellyfinCandidate, type JellyfinUserSummary, type WatchImportBatchItem } from '@omnarr/contracts';

const TICKS_PER_SECOND = 10_000_000;
const MOVIE_TYPE = 'MediaBrowser.Controller.Entities.Movies.Movie';
const EPISODE_TYPE = 'MediaBrowser.Controller.Entities.TV.Episode';
const ADMIN_PERMISSION_KIND = 0;

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_READONLY = 8;
const SQLITE_CORRUPT = 11;
const SQLITE_CANTOPEN = 14;
const SQLITE_NOTADB = 26;

const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  Users: ['Id', 'Username'],
  Permissions: ['UserId', 'Kind', 'Value'],
  BaseItems: ['Id', 'Type', 'Name', 'SeriesName', 'SeriesId', 'ParentIndexNumber', 'IndexNumber', 'Path'],
  BaseItemProviders: ['ItemId', 'ProviderId', 'ProviderValue'],
  UserData: ['ItemId', 'UserId', 'Played', 'PlaybackPositionTicks', 'LastPlayedDate'],
};

export type InspectJellyfinOutcome =
  | { outcome: 'noData' }
  | { outcome: 'unreadable'; reason: string }
  | { outcome: 'ready'; lastModifiedAt: number; users: JellyfinUserSummary[] };

export type ReadJellyfinItemsOutcome = { outcome: 'noData' } | { outcome: 'unreadable'; reason: string } | { outcome: 'ok'; items: WatchImportBatchItem[] };

function sqliteErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('errcode' in error)) return undefined;
  const code = (error as { errcode: unknown }).errcode;
  return typeof code === 'number' ? code : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'errstr' in error && typeof (error as { errstr: unknown }).errstr === 'string') {
    return (error as { errstr: string }).errstr;
  }
  return '';
}

function classifySqliteError(error: unknown): string {
  const code = sqliteErrorCode(error);
  if (code === SQLITE_BUSY || code === SQLITE_LOCKED) {
    return "Jellyfin's database is locked. Stop Jellyfin and try again.";
  }
  if (code === SQLITE_CORRUPT || code === SQLITE_NOTADB) {
    return "Jellyfin's database is damaged or not a valid SQLite file.";
  }
  const message = errorMessage(error);
  return message ? `Could not read Jellyfin's database: ${message}` : "Could not read Jellyfin's database.";
}

function dbFileInfo(configDir: string): { dbPath: string; lastModifiedAt: number } | null {
  const dbPath = join(configDir, 'data', 'jellyfin.db');
  try {
    const info = statSync(dbPath);
    if (!info.isFile() || info.size === 0) return null;
    return { dbPath, lastModifiedAt: Math.floor(info.mtimeMs) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

function hasActiveJournalSidecar(dbPath: string): boolean {
  return existsSync(`${dbPath}-wal`) || existsSync(`${dbPath}-journal`);
}

function openReadOnly(dbPath: string): DatabaseSync {
  const immutableUri = `file:${encodeURI(dbPath)}?mode=ro&immutable=1`;
  if (!hasActiveJournalSidecar(dbPath)) {
    return new DatabaseSync(immutableUri, { readOnly: true });
  }
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    const code = sqliteErrorCode(error);
    if (code === SQLITE_READONLY || code === SQLITE_CANTOPEN) {
      accessSync(dbPath, constants.R_OK);
      return new DatabaseSync(immutableUri, { readOnly: true });
    }
    throw error;
  }
}

function validateSchema(db: DatabaseSync): string | null {
  const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  if (typeof versionRow?.user_version === 'number' && versionRow.user_version > 0) {
    return "Jellyfin's database uses a newer schema that this version of omnarr can't read.";
  }
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
    if (columns.length === 0) {
      return "Jellyfin's database uses an unsupported or newer schema.";
    }
    const present = new Set(columns.map((column) => column.name));
    for (const name of required) {
      if (!present.has(name)) {
        return "Jellyfin's database uses an unsupported or newer schema.";
      }
    }
  }
  return null;
}

type DbReadOutcome<T> = { outcome: 'noData' } | { outcome: 'unreadable'; reason: string } | T;

function withJellyfinDb<T>(configDir: string, read: (db: DatabaseSync, lastModifiedAt: number) => T): DbReadOutcome<T> {
  let info: { dbPath: string; lastModifiedAt: number } | null;
  try {
    info = dbFileInfo(configDir);
  } catch (error) {
    return { outcome: 'unreadable', reason: classifySqliteError(error) };
  }
  if (!info) return { outcome: 'noData' };

  let db: DatabaseSync | undefined;
  try {
    db = openReadOnly(info.dbPath);
    const schemaError = validateSchema(db);
    if (schemaError) return { outcome: 'unreadable', reason: schemaError };
    return read(db, info.lastModifiedAt);
  } catch (error) {
    return { outcome: 'unreadable', reason: classifySqliteError(error) };
  } finally {
    db?.close();
  }
}

export function parseJellyfinDate(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withT = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(withT) ? withT : `${withT}Z`;
  const parsed = Date.parse(withZone);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function inspectJellyfinDb(configDir: string): InspectJellyfinOutcome {
  return withJellyfinDb(configDir, (db, lastModifiedAt) => {
    const userRows = db
      .prepare(
        `SELECT u.Id AS id, u.Username AS username,
                EXISTS(
                  SELECT 1 FROM Permissions p
                  WHERE p.UserId = u.Id AND p.Kind = ? AND p.Value = 1
                ) AS isAdmin
         FROM Users u
         ORDER BY u.Username COLLATE NOCASE ASC`,
      )
      .all(ADMIN_PERMISSION_KIND) as { id: string; username: string; isAdmin: number }[];

    const countRows = db
      .prepare(
        `SELECT ud.UserId AS userId,
                SUM(CASE WHEN ud.maxPlayed = 1 THEN 1 ELSE 0 END) AS watchedCount,
                SUM(CASE WHEN ud.maxTicks > 0 THEN 1 ELSE 0 END) AS resumeCount
         FROM (
           SELECT u.UserId, u.ItemId,
                  MAX(u.Played) AS maxPlayed,
                  MAX(u.PlaybackPositionTicks) AS maxTicks
           FROM UserData u
           INNER JOIN BaseItems b ON b.Id = u.ItemId
           WHERE b.Type IN (?, ?) AND (u.Played = 1 OR u.PlaybackPositionTicks > 0)
           GROUP BY u.UserId, u.ItemId
         ) ud
         GROUP BY ud.UserId`,
      )
      .all(MOVIE_TYPE, EPISODE_TYPE) as { userId: string; watchedCount: number; resumeCount: number }[];

    const countsByUser = new Map(countRows.map((row) => [row.userId, row]));
    const users: JellyfinUserSummary[] = userRows.map((row) => {
      const counts = countsByUser.get(row.id);
      return {
        id: row.id,
        username: row.username,
        isAdmin: row.isAdmin === 1,
        resumeCount: Number(counts?.resumeCount ?? 0),
        watchedCount: Number(counts?.watchedCount ?? 0),
      };
    });

    return { outcome: 'ready' as const, lastModifiedAt, users };
  });
}

type RawItemRow = {
  itemId: string;
  userId: string;
  username: string;
  type: string;
  name: string | null;
  seriesName: string | null;
  seriesId: string | null;
  season: number | null;
  episode: number | null;
  path: string | null;
  played: number;
  ticks: number;
  lastPlayedDate: string | null;
};

type ProviderMap = Map<string, { tmdbId?: string; tvdbId?: string; imdbId?: string }>;

function loadProviders(db: DatabaseSync, itemIds: string[]): ProviderMap {
  const map: ProviderMap = new Map();
  if (itemIds.length === 0) return map;
  const unique = [...new Set(itemIds)];
  const chunkSize = 400;
  for (let start = 0; start < unique.length; start += chunkSize) {
    const chunk = unique.slice(start, start + chunkSize);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT ItemId AS itemId, ProviderId AS providerId, ProviderValue AS providerValue FROM BaseItemProviders WHERE ItemId IN (${placeholders})`)
      .all(...chunk) as { itemId: string; providerId: string; providerValue: string }[];
    for (const row of rows) {
      const key = row.providerId.trim().toLowerCase();
      if (key !== 'tmdb' && key !== 'tvdb' && key !== 'imdb') continue;
      const entry = map.get(row.itemId) ?? {};
      if (key === 'tmdb') entry.tmdbId = row.providerValue.trim();
      else if (key === 'tvdb') entry.tvdbId = row.providerValue.trim();
      else entry.imdbId = row.providerValue.trim();
      map.set(row.itemId, entry);
    }
  }
  return map;
}

function displayTitleOf(row: RawItemRow, kind: 'movie' | 'episode'): string {
  if (kind === 'movie') return row.name?.trim() || 'Untitled movie';
  const series = row.seriesName?.trim();
  const episode = row.name?.trim();
  if (series && episode) return `${series} — ${episode}`;
  return series || episode || 'Untitled episode';
}

function itemMergeKey(item: WatchImportBatchItem, jellyfinItemId: string): string {
  if (item.path) return `${item.viewerId}:path:${item.path}`;
  const provider = item.tmdbId ? `tmdb:${item.tmdbId}` : item.tvdbId ? `tvdb:${item.tvdbId}` : item.imdbId ? `imdb:${item.imdbId}` : null;
  if (provider) {
    return item.kind === 'movie' ? `${item.viewerId}:movie:${provider}` : `${item.viewerId}:ep:${provider}:${item.season ?? 'x'}:${item.episode ?? 'x'}`;
  }
  return `${item.viewerId}:id:${jellyfinItemId}`;
}

export function readJellyfinWatchItems(configDir: string, mapping: Record<string, string>, fileExists: (path: string) => boolean): ReadJellyfinItemsOutcome {
  const jellyfinUserIds = Object.keys(mapping);
  return withJellyfinDb(configDir, (db) => {
    if (jellyfinUserIds.length === 0) return { outcome: 'ok' as const, items: [] };
    const placeholders = jellyfinUserIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT ud.ItemId AS itemId,
                ud.UserId AS userId,
                u.Username AS username,
                b.Type AS type,
                b.Name AS name,
                b.SeriesName AS seriesName,
                b.SeriesId AS seriesId,
                b.ParentIndexNumber AS season,
                b.IndexNumber AS episode,
                b.Path AS path,
                ud.Played AS played,
                ud.PlaybackPositionTicks AS ticks,
                ud.LastPlayedDate AS lastPlayedDate
         FROM UserData ud
         INNER JOIN Users u ON u.Id = ud.UserId
         INNER JOIN BaseItems b ON b.Id = ud.ItemId
         WHERE ud.UserId IN (${placeholders})
           AND b.Type IN (?, ?)
           AND (ud.Played = 1 OR ud.PlaybackPositionTicks > 0)
         ORDER BY ud.ItemId ASC, ud.UserId ASC`,
      )
      .all(...jellyfinUserIds, MOVIE_TYPE, EPISODE_TYPE) as RawItemRow[];

    const providerTargets: string[] = [];
    for (const row of rows) {
      if (row.type === MOVIE_TYPE) providerTargets.push(row.itemId);
      else if (row.seriesId) providerTargets.push(row.seriesId);
    }
    const providers = loadProviders(db, providerTargets);

    const mergedByKey = new Map<string, WatchImportBatchItem>();
    for (const row of rows) {
      const viewerId = mapping[row.userId];
      if (!viewerId) continue;
      const kind: 'movie' | 'episode' = row.type === MOVIE_TYPE ? 'movie' : 'episode';
      const providerOwner = kind === 'movie' ? row.itemId : row.seriesId;
      const ext = providerOwner ? providers.get(providerOwner) : undefined;
      const itemPath = row.path?.trim() || undefined;
      const candidate: WatchImportBatchItem = {
        viewerId,
        jellyfinUserId: row.userId,
        jellyfinUsername: row.username,
        kind,
        title: displayTitleOf(row, kind),
        ...(kind === 'episode' && typeof row.season === 'number' ? { season: row.season } : {}),
        ...(kind === 'episode' && typeof row.episode === 'number' ? { episode: row.episode } : {}),
        ...(itemPath ? { path: itemPath } : {}),
        fileExists: itemPath ? fileExists(itemPath) : false,
        ...(ext?.tmdbId ? { tmdbId: ext.tmdbId } : {}),
        ...(ext?.tvdbId ? { tvdbId: ext.tvdbId } : {}),
        ...(ext?.imdbId ? { imdbId: ext.imdbId } : {}),
        positionSeconds: row.ticks > 0 ? row.ticks / TICKS_PER_SECOND : 0,
        watched: row.played === 1,
        lastPlayedAt: parseJellyfinDate(row.lastPlayedDate),
      };
      const key = itemMergeKey(candidate, row.itemId);
      const previous = mergedByKey.get(key);
      mergedByKey.set(key, previous ? pickNewerJellyfinCandidate(previous, candidate) : candidate);
    }

    return { outcome: 'ok' as const, items: [...mergedByKey.values()] };
  });
}
