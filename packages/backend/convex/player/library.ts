import { type LibraryKind, type PlayerUnit, type PlayerUnitRow, type PlayerWork, type PlayerWorkCard } from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { durationSecondsOf, primaryFileOf } from '../library/primary';
import { IMAGE_SIZE, storedUrl, workImages } from '../metadata/images';
import { unitWatch, watchStateOf } from './watch';

type PlayableUnit = { unit: Doc<'units'>; file: Doc<'files'> };

async function playableUnitsOf(ctx: QueryCtx, workId: Id<'works'>): Promise<PlayableUnit[]> {
  const units = await ctx.db
    .query('units')
    .withIndex('by_work', (q) => q.eq('workId', workId))
    .collect();
  const playable: PlayableUnit[] = [];
  for (const unit of units) {
    const file = await primaryFileOf(ctx, unit._id);
    if (file) playable.push({ unit, file });
  }
  return playable;
}

async function hasPlayableUnit(ctx: QueryCtx, workId: Id<'works'>): Promise<boolean> {
  for await (const unit of ctx.db.query('units').withIndex('by_work', (q) => q.eq('workId', workId))) if (await primaryFileOf(ctx, unit._id)) return true;
  return false;
}

type WorkView = { card: PlayerWorkCard; backdrop: { backdropUrl?: string }; overview: { overview?: string } };

async function workView(ctx: QueryCtx, work: Doc<'works'>): Promise<WorkView> {
  const { meta, posterUrl, backdropUrl } = await workImages(ctx, work._id);
  return {
    card: {
      workId: work._id,
      kind: work.kind,
      title: work.title,
      ...(work.year !== undefined ? { year: work.year } : {}),
      ...(posterUrl ? { posterUrl } : {}),
    },
    backdrop: backdropUrl ? { backdropUrl } : {},
    overview: meta?.overview ? { overview: meta.overview } : {},
  };
}

export async function playerLibrary(ctx: QueryCtx, kind: LibraryKind): Promise<PlayerWorkCard[]> {
  const library = (await ctx.db.query('libraries').collect()).find((row) => row.kind === kind);
  if (!library) return [];
  const works = await ctx.db
    .query('works')
    .withIndex('by_library', (q) => q.eq('libraryId', library._id))
    .collect();
  const cards = await Promise.all(works.map(async (work) => ((await hasPlayableUnit(ctx, work._id)) ? (await workView(ctx, work)).card : null)));
  return cards.filter((card) => card !== null).sort((a, b) => a.title.localeCompare(b.title));
}

async function rowOf(ctx: QueryCtx, viewerId: string, { unit, file }: PlayableUnit): Promise<PlayerUnitRow> {
  const meta = await ctx.db
    .query('unitMetadata')
    .withIndex('by_unit', (q) => q.eq('unitId', unit._id))
    .unique();
  const stillUrl = await storedUrl(ctx, meta?.stillPath, IMAGE_SIZE.still);
  const durationSeconds = durationSecondsOf(file);
  return {
    unitId: unit._id,
    kind: unit.kind,
    ...(unit.tmdbSeason !== undefined ? { season: unit.tmdbSeason } : {}),
    ...(unit.tmdbEpisode !== undefined ? { episode: unit.tmdbEpisode } : {}),
    ...(unit.title !== undefined ? { title: unit.title } : {}),
    ...(meta?.overview ? { overview: meta.overview } : {}),
    ...(stillUrl ? { stillUrl } : {}),
    durationSeconds,
    watch: unitWatch(await watchStateOf(ctx, viewerId, unit._id), durationSeconds),
  };
}

const inEpisodeOrder = (a: PlayableUnit, b: PlayableUnit): number =>
  (a.unit.tmdbSeason ?? Infinity) - (b.unit.tmdbSeason ?? Infinity) || (a.unit.tmdbEpisode ?? Infinity) - (b.unit.tmdbEpisode ?? Infinity);

export async function playerWork(ctx: QueryCtx, viewerId: string, workId: Id<'works'>): Promise<PlayerWork | null> {
  const work = await ctx.db.get(workId);
  const playable = work ? await playableUnitsOf(ctx, workId) : [];
  if (!work || playable.length === 0) return null;
  const units = await Promise.all(playable.sort(inEpisodeOrder).map((entry) => rowOf(ctx, viewerId, entry)));
  const { card, backdrop, overview } = await workView(ctx, work);
  return { ...card, ...backdrop, ...overview, units };
}

export async function playerUnit(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>): Promise<PlayerUnit | null> {
  const unit = await ctx.db.get(unitId);
  const file = unit && (await primaryFileOf(ctx, unitId));
  const work = unit && (await ctx.db.get(unit.workId));
  if (!unit || !file || !work) return null;
  const { card, backdrop } = await workView(ctx, work);
  return { ...(await rowOf(ctx, viewerId, { unit, file })), work: { ...card, ...backdrop } };
}
