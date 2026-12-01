import {
  type LibraryKind,
  type PlayerUnit,
  type PlayerUnitRow,
  type PlayerWork,
  type PlayerWorkCard,
  type PlayerWorkHead,
  type UnitState,
  type UnitWatch,
  type WorkWatch,
} from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { durationSecondsOf, primaryFileOf } from '../library/primary';
import { IMAGE_SIZE, storedUrl, workImages } from '../metadata/images';
import { playableSourcesOf } from './play';
import { unitWatch, watchStateOf } from './watch';

type WatchedUnit = { unit: Doc<'units'>; durationSeconds: number | null; watch: UnitWatch; watchedAt: number };

type Watches = Map<Id<'units'>, Doc<'watchStates'>>;

type WorkImages = Awaited<ReturnType<typeof workImages>>;

const inEpisodeOrder = (a: Doc<'units'>, b: Doc<'units'>): number =>
  (a.tmdbSeason ?? Infinity) - (b.tmdbSeason ?? Infinity) || (a.tmdbEpisode ?? Infinity) - (b.tmdbEpisode ?? Infinity);

const PUBLISHED_STATES: ReadonlySet<UnitState> = new Set(['ready', 'notInTargetFormat']);

async function hasPrimary(ctx: QueryCtx, unit: Doc<'units'>): Promise<boolean> {
  if (PUBLISHED_STATES.has(unit.derivedState)) return true;
  return unit.derivedState === 'preparing' && (await primaryFileOf(ctx, unit._id)) !== null;
}

async function playableUnitsOf(ctx: QueryCtx, workId: Id<'works'>): Promise<Doc<'units'>[]> {
  const units = await ctx.db
    .query('units')
    .withIndex('by_work', (q) => q.eq('workId', workId))
    .collect();
  const kept = await Promise.all(units.map(async (unit) => ((await hasPrimary(ctx, unit)) ? [unit] : [])));
  return kept.flat().sort(inEpisodeOrder);
}

async function viewerWatches(ctx: QueryCtx, viewerId: string): Promise<Watches> {
  const rows = await ctx.db
    .query('watchStates')
    .withIndex('by_viewer_unit', (q) => q.eq('viewerId', viewerId))
    .collect();
  return new Map(rows.map((row) => [row.unitId, row]));
}

async function watchesOfUnits(ctx: QueryCtx, viewerId: string, units: Doc<'units'>[]): Promise<Watches> {
  const rows = await Promise.all(units.map((unit) => watchStateOf(ctx, viewerId, unit._id)));
  return new Map(rows.flatMap((row) => (row ? [[row.unitId, row] as const] : [])));
}

async function firstPrimaryFile(ctx: QueryCtx, units: Doc<'units'>[]): Promise<Doc<'files'> | undefined> {
  for (const unit of units) {
    const file = await primaryFileOf(ctx, unit._id);
    if (file) return file;
  }
  return undefined;
}

async function progressOf(ctx: QueryCtx, units: Doc<'units'>[], watches: Watches): Promise<number | null> {
  const partway = units
    .flatMap((unit) => watches.get(unit._id) ?? [])
    .filter((row) => row.positionSeconds > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const row of partway) {
    const file = await primaryFileOf(ctx, row.unitId);
    const durationSeconds = file && durationSecondsOf(file);
    const progress = durationSeconds ? progressAt(unitWatch(row, durationSeconds), durationSeconds) : null;
    if (progress !== null) return progress;
  }
  return null;
}

const progressAt = ({ resumeSeconds }: UnitWatch, durationSeconds: number | null): number | null =>
  resumeSeconds !== null && durationSeconds ? Math.min(1, resumeSeconds / durationSeconds) : null;

const seasonCount = (units: Doc<'units'>[]): number => new Set(units.flatMap((unit) => (unit.tmdbSeason === undefined ? [] : [unit.tmdbSeason]))).size;

const titleOf = (work: Doc<'works'>, { posterUrl }: WorkImages) => ({
  workId: work._id,
  title: work.title,
  ...(work.year !== undefined ? { year: work.year } : {}),
  ...(posterUrl ? { posterUrl } : {}),
});

const workHead = (work: Doc<'works'>, images: WorkImages): PlayerWorkHead => ({
  ...titleOf(work, images),
  kind: work.kind,
  ...(images.backdropUrl ? { backdropUrl: images.backdropUrl } : {}),
});

type CardFacts = { units: Doc<'units'>[]; watch: WorkWatch; durationSeconds: number | null };

function cardOf(work: Doc<'works'>, images: WorkImages, { units, watch, durationSeconds }: CardFacts): PlayerWorkCard {
  const common = { ...titleOf(work, images), watch };
  return work.kind === 'series' ? { ...common, kind: 'series', seasons: seasonCount(units) } : { ...common, kind: 'movie', durationSeconds };
}

async function libraryCardOf(ctx: QueryCtx, work: Doc<'works'>, watches: Watches): Promise<PlayerWorkCard | null> {
  const units = await playableUnitsOf(ctx, work._id);
  const first = await firstPrimaryFile(ctx, units);
  if (!first) return null;
  const watch = { watched: units.every((unit) => watches.get(unit._id)?.watched === true), progress: await progressOf(ctx, units, watches) };
  return cardOf(work, await workImages(ctx, work._id), { units, watch, durationSeconds: durationSecondsOf(first) });
}

export async function playerLibrary(ctx: QueryCtx, viewerId: string, kind: LibraryKind): Promise<PlayerWorkCard[]> {
  const library = (await ctx.db.query('libraries').collect()).find((row) => row.kind === kind);
  if (!library) return [];
  const works = await ctx.db
    .query('works')
    .withIndex('by_library', (q) => q.eq('libraryId', library._id))
    .collect();
  const watches = await viewerWatches(ctx, viewerId);
  const cards = await Promise.all(works.map((work) => libraryCardOf(ctx, work, watches)));
  return cards.filter((card) => card !== null).sort((a, b) => a.title.localeCompare(b.title));
}

async function watchedUnitsOf(ctx: QueryCtx, units: Doc<'units'>[], watches: Watches): Promise<WatchedUnit[]> {
  const watched: WatchedUnit[] = [];
  for (const unit of units) {
    const file = await primaryFileOf(ctx, unit._id);
    if (!file) continue;
    const row = watches.get(unit._id) ?? null;
    const durationSeconds = durationSecondsOf(file);
    watched.push({ unit, durationSeconds, watch: unitWatch(row, durationSeconds), watchedAt: row?.updatedAt ?? 0 });
  }
  return watched;
}

function partwayMostRecently(units: WatchedUnit[]): WatchedUnit | undefined {
  let latest: WatchedUnit | undefined;
  for (const entry of units) if (entry.watch.resumeSeconds !== null && (!latest || entry.watchedAt > latest.watchedAt)) latest = entry;
  return latest;
}

async function rowOf(ctx: QueryCtx, { unit, durationSeconds, watch }: WatchedUnit): Promise<PlayerUnitRow> {
  const meta = await ctx.db
    .query('unitMetadata')
    .withIndex('by_unit', (q) => q.eq('unitId', unit._id))
    .unique();
  const stillUrl = await storedUrl(ctx, meta?.stillPath, IMAGE_SIZE.still);
  return {
    unitId: unit._id,
    kind: unit.kind,
    ...(unit.tmdbSeason !== undefined ? { season: unit.tmdbSeason } : {}),
    ...(unit.tmdbEpisode !== undefined ? { episode: unit.tmdbEpisode } : {}),
    ...(unit.title !== undefined ? { title: unit.title } : {}),
    ...(meta?.overview ? { overview: meta.overview } : {}),
    ...(stillUrl ? { stillUrl } : {}),
    durationSeconds,
    watch,
  };
}

const atLeastOne = <T>(items: T[]): items is [T, ...T[]] => items.length > 0;

export async function playerWork(ctx: QueryCtx, viewerId: string, workId: Id<'works'>): Promise<PlayerWork | null> {
  const work = await ctx.db.get(workId);
  if (!work) return null;
  const playable = await playableUnitsOf(ctx, workId);
  const watched = await watchedUnitsOf(ctx, playable, await watchesOfUnits(ctx, viewerId, playable));
  if (!atLeastOne(watched)) return null;
  const images = await workImages(ctx, workId);
  const partway = partwayMostRecently(watched);
  const watch = { watched: watched.every((entry) => entry.watch.watched), progress: partway ? progressAt(partway.watch, partway.durationSeconds) : null };
  const card = cardOf(work, images, { units: watched.map((entry) => entry.unit), watch, durationSeconds: watched[0].durationSeconds });
  const nextUnitId = (partway ?? watched.find((entry) => !entry.watch.watched) ?? watched[0]).unit._id;
  const nextPlayable = await playableSourcesOf(ctx, nextUnitId);
  if (!nextPlayable) return null;
  return {
    ...card,
    ...(images.backdropUrl ? { backdropUrl: images.backdropUrl } : {}),
    ...(images.meta?.overview ? { overview: images.meta.overview } : {}),
    units: await Promise.all(watched.map((entry) => rowOf(ctx, entry))),
    nextUnitId,
    nextPlayable,
  };
}

export async function playerUnit(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>): Promise<PlayerUnit | null> {
  const unit = await ctx.db.get(unitId);
  const work = unit && (await ctx.db.get(unit.workId));
  if (!unit || !work || !(await hasPrimary(ctx, unit))) return null;
  const [watched] = await watchedUnitsOf(ctx, [unit], await watchesOfUnits(ctx, viewerId, [unit]));
  const playable = await playableSourcesOf(ctx, unitId);
  if (!watched || !playable) return null;
  return { ...(await rowOf(ctx, watched)), work: workHead(work, await workImages(ctx, work._id)), playable };
}
