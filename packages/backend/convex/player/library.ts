import {
  type LibraryKind,
  type PlayableSources,
  type PlayerNext,
  type PlayerUnit,
  type PlayerUnitCard,
  type PlayerUnitRow,
  type PlayerWork,
  type PlayerWorkCard,
  type PlayerWorkHead,
  type PlayerWorkState,
  type UnitWatch,
  type WorkWatch,
} from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { durationSecondsOf, primaryFileOf } from '../library/primary';
import { IMAGE_SIZE, storedUrl, workImages } from '../metadata/images';
import { titleDetails } from './details';
import { playableSourcesOf } from './play';
import { calendarDate, canPlay, episodeAfter, isSpecial, nextEpisode, shownAmong, shownUnitOf, shownUnitsOf, type ShownUnit, unitsOfWork } from './shown';
import { timelineOf, unitWatch, UNKNOWN_TIMELINE, watchStateOf } from './watch';

export type WatchedUnit = ShownUnit & { durationSeconds: number | null; watch: UnitWatch; watchedAt: number };

export type Watches = Map<Id<'units'>, Doc<'watchStates'>>;

type WorkImages = Awaited<ReturnType<typeof workImages>>;

export async function viewerWatches(ctx: QueryCtx, viewerId: string): Promise<Watches> {
  const rows = await ctx.db
    .query('watchStates')
    .withIndex('by_viewer_unit', (q) => q.eq('viewerId', viewerId))
    .collect();
  return new Map(rows.map((row) => [row.unitId, row]));
}

async function watchesOfUnits(ctx: QueryCtx, viewerId: string, shown: ShownUnit[]): Promise<Watches> {
  const rows = await Promise.all(shown.map(({ unit }) => watchStateOf(ctx, viewerId, unit._id)));
  return new Map(rows.flatMap((row) => (row ? [[row.unitId, row] as const] : [])));
}

async function firstPrimaryFile(ctx: QueryCtx, shown: ShownUnit[]): Promise<Doc<'files'> | undefined> {
  for (const { unit } of shown.filter(canPlay)) {
    const file = await primaryFileOf(ctx, unit._id);
    if (file) return file;
  }
  return undefined;
}

const progressAt = ({ resumeSeconds }: UnitWatch, durationSeconds: number | null): number | null =>
  resumeSeconds !== null && durationSeconds ? Math.min(1, resumeSeconds / durationSeconds) : null;

const progressOf = (partway: WatchedUnit | undefined): number | null => (partway ? progressAt(partway.watch, partway.durationSeconds) : null);

function allPlayableWatched<T extends ShownUnit>(shown: T[], isWatched: (entry: T) => boolean): boolean {
  const playable = shown.filter(canPlay);
  return playable.length > 0 && playable.every(isWatched);
}

function workStateOf(shown: ShownUnit[]): PlayerWorkState {
  if (shown.some(canPlay)) return { name: 'playable' };
  return shown[0]?.state ?? { name: 'nothingYet' };
}

const seasonCount = (shown: ShownUnit[]): number => new Set(shown.flatMap(({ unit }) => (unit.tmdbSeason === undefined ? [] : [unit.tmdbSeason]))).size;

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

type CardFacts = { shown: ShownUnit[]; watch: WorkWatch; durationSeconds: number | null };

function cardOf(work: Doc<'works'>, images: WorkImages, { shown, watch, durationSeconds }: CardFacts): PlayerWorkCard {
  const common = { ...titleOf(work, images), watch, state: workStateOf(shown) };
  return work.kind === 'series' ? { ...common, kind: 'series', seasons: seasonCount(shown) } : { ...common, kind: 'movie', durationSeconds };
}

export async function workCardOf(ctx: QueryCtx, work: Doc<'works'>, watches: Watches, now: number): Promise<PlayerWorkCard> {
  const shown = await shownUnitsOf(ctx, work._id, now);
  const first = await firstPrimaryFile(ctx, shown);
  const watch = {
    watched: allPlayableWatched(shown, ({ unit }) => watches.get(unit._id)?.watched === true),
    progress: progressOf(await partwayMostRecently(ctx, shown, watches)),
  };
  return cardOf(work, await workImages(ctx, work._id), { shown, watch, durationSeconds: first ? durationSecondsOf(first) : null });
}

export async function worksByTitle(ctx: QueryCtx, libraryId: Id<'libraries'>): Promise<Doc<'works'>[]> {
  const works = await ctx.db
    .query('works')
    .withIndex('by_library', (q) => q.eq('libraryId', libraryId))
    .collect();
  return works.sort((a, b) => a.title.localeCompare(b.title));
}

export async function playerLibrary(ctx: QueryCtx, viewerId: string, kind: LibraryKind, now: number): Promise<PlayerWorkCard[]> {
  const library = (await ctx.db.query('libraries').collect()).find((row) => row.kind === kind);
  if (!library) return [];
  const watches = await viewerWatches(ctx, viewerId);
  return Promise.all((await worksByTitle(ctx, library._id)).map((work) => workCardOf(ctx, work, watches, now)));
}

export async function watchedUnitOf(ctx: QueryCtx, entry: ShownUnit, watches: Watches): Promise<WatchedUnit> {
  const row = watches.get(entry.unit._id) ?? null;
  const watchedAt = row?.updatedAt ?? 0;
  if (!canPlay(entry)) return { ...entry, durationSeconds: null, watch: { watched: row?.watched ?? false, resumeSeconds: null }, watchedAt };
  const file = await primaryFileOf(ctx, entry.unit._id);
  const timeline = file ? await timelineOf(ctx, entry.unit._id, file) : UNKNOWN_TIMELINE;
  return { ...entry, durationSeconds: timeline.durationSeconds, watch: unitWatch(row, timeline), watchedAt };
}

const isWatchedUnit = (entry: ShownUnit | WatchedUnit): entry is WatchedUnit => 'watch' in entry;

export async function partwayMostRecently(ctx: QueryCtx, shown: (ShownUnit | WatchedUnit)[], watches: Watches): Promise<WatchedUnit | undefined> {
  const started = shown
    .flatMap((entry) => {
      const row = watches.get(entry.unit._id);
      return canPlay(entry) && row && row.positionSeconds > 0 ? [{ entry, at: row.updatedAt }] : [];
    })
    .sort((a, b) => b.at - a.at);
  for (const { entry } of started) {
    const watched = isWatchedUnit(entry) ? entry : await watchedUnitOf(ctx, entry, watches);
    if (watched.watch.resumeSeconds !== null) return watched;
  }
  return undefined;
}

async function rowOf(ctx: QueryCtx, { unit, durationSeconds, watch, state }: WatchedUnit): Promise<PlayerUnitRow> {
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
    ...(unit.airDateUtc !== undefined ? { airDate: calendarDate(unit.airDateUtc) } : {}),
    durationSeconds,
    watch,
    state,
  };
}

const ENDED_STATUSES: ReadonlySet<string> = new Set(['Ended', 'Canceled']);

function endYearOf(work: Doc<'works'>, meta: Doc<'workMetadata'> | null, units: Doc<'units'>[]): { endYear?: number } {
  if (work.kind !== 'series' || meta?.tmdbStatus === undefined || !ENDED_STATUSES.has(meta.tmdbStatus)) return {};
  const airDates = units.flatMap(({ airDateUtc }) => (airDateUtc === undefined ? [] : [airDateUtc]));
  return airDates.length === 0 ? {} : { endYear: new Date(Math.max(...airDates)).getUTCFullYear() };
}

async function sourcesWhenPlayable(ctx: QueryCtx, entry: ShownUnit | undefined): Promise<PlayableSources | undefined> {
  if (!entry || !canPlay(entry)) return undefined;
  return (await playableSourcesOf(ctx, entry.unit._id)) ?? undefined;
}

const mainUnit = (watched: WatchedUnit[], partway: WatchedUnit | undefined): WatchedUnit | undefined =>
  partway ?? nextEpisode(watched, (entry) => entry.watch.watched) ?? watched.find(canPlay) ?? watched[0];

export async function playerWork(ctx: QueryCtx, viewerId: string, workId: Id<'works'>, now: number): Promise<PlayerWork | null> {
  const work = await ctx.db.get(workId);
  if (!work) return null;
  const units = await unitsOfWork(ctx, workId);
  const shown = await shownAmong(ctx, units, now);
  const watches = await watchesOfUnits(ctx, viewerId, shown);
  const watched = await Promise.all(shown.map((entry) => watchedUnitOf(ctx, entry, watches)));
  const images = await workImages(ctx, workId);
  const partway = await partwayMostRecently(ctx, watched, watches);
  const watch = { watched: allPlayableWatched(watched, (entry) => entry.watch.watched), progress: progressOf(partway) };
  const durationSeconds = watched.find(canPlay)?.durationSeconds ?? null;
  const next = mainUnit(watched, partway);
  const nextPlayable = await sourcesWhenPlayable(ctx, next);
  return {
    ...cardOf(work, images, { shown, watch, durationSeconds }),
    ...endYearOf(work, images.meta, units),
    ...(images.backdropUrl ? { backdropUrl: images.backdropUrl } : {}),
    ...(images.meta?.overview ? { overview: images.meta.overview } : {}),
    units: await Promise.all(watched.map((entry) => rowOf(ctx, entry))),
    ...(next ? { nextUnitId: next.unit._id } : {}),
    ...(nextPlayable && { nextPlayable }),
    details: await titleDetails(ctx, workId),
  };
}

export async function unitCardOf(ctx: QueryCtx, entry: WatchedUnit, work: Doc<'works'>): Promise<PlayerUnitCard> {
  return { ...(await rowOf(ctx, entry)), work: workHead(work, await workImages(ctx, work._id)) };
}

export async function playerUnit(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>, now: number): Promise<PlayerUnit | null> {
  const unit = await ctx.db.get(unitId);
  const work = unit && (await ctx.db.get(unit.workId));
  const shown = unit && (await shownUnitOf(ctx, unit, now));
  if (!work || !shown) return null;
  const card = await unitCardOf(ctx, await watchedUnitOf(ctx, shown, await watchesOfUnits(ctx, viewerId, [shown])), work);
  const playable = await sourcesWhenPlayable(ctx, shown);
  return { ...card, details: await titleDetails(ctx, work._id), ...(playable && { playable }) };
}

export async function playerNext(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>, now: number): Promise<PlayerNext | null> {
  const unit = await ctx.db.get(unitId);
  const work = unit && (await ctx.db.get(unit.workId));
  if (!work) return null;
  if (work.kind === 'movie' || isSpecial(unit)) return { name: 'nothing' };
  const next = episodeAfter(await shownUnitsOf(ctx, work._id, now), unit);
  if (!next) return { name: 'seriesDone' };
  const watched = await watchedUnitOf(ctx, next, await watchesOfUnits(ctx, viewerId, [next]));
  const playable = await sourcesWhenPlayable(ctx, next);
  return { name: 'episode', unit: await rowOf(ctx, watched), ...(playable && { playable }) };
}
