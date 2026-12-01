import { filesArePreparing, type UnitState, type ViewerUnitState } from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { unitSnapshot } from '../lib/derivedState';
import { primaryFileOf } from '../library/primary';

export type ShownUnit = { unit: Doc<'units'>; state: ViewerUnitState };

const SPECIALS_SEASON = 0;

const seasonRank = ({ tmdbSeason }: Doc<'units'>): number => (tmdbSeason === undefined || tmdbSeason === SPECIALS_SEASON ? Infinity : tmdbSeason);

const compareInViewerOrder = (a: Doc<'units'>, b: Doc<'units'>): number =>
  seasonRank(a) - seasonRank(b) || (a.tmdbEpisode ?? Infinity) - (b.tmdbEpisode ?? Infinity);

export const isSpecial = (unit: Doc<'units'>): boolean => unit.tmdbSeason === SPECIALS_SEASON;

const STATES_THAT_MAY_HAVE_A_PRIMARY: ReadonlySet<UnitState> = new Set(['notInTargetFormat', 'preparing']);

async function hasPrimary(ctx: QueryCtx, unit: Doc<'units'>): Promise<boolean> {
  if (unit.derivedState === 'ready') return true;
  return STATES_THAT_MAY_HAVE_A_PRIMARY.has(unit.derivedState) && (await primaryFileOf(ctx, unit._id)) !== null;
}

async function unmonitoredFilesArePreparing(ctx: QueryCtx, unit: Doc<'units'>, now: number): Promise<boolean> {
  const anyVersion = await ctx.db
    .query('fileVersions')
    .withIndex('by_unit', (q) => q.eq('unitId', unit._id))
    .first();
  return anyVersion !== null && filesArePreparing(await unitSnapshot(ctx, unit, now));
}

async function isPreparing(ctx: QueryCtx, unit: Doc<'units'>, now: number): Promise<boolean> {
  if (unit.derivedState === 'preparing') return true;
  return unit.derivedState === 'notMonitored' && unmonitoredFilesArePreparing(ctx, unit, now);
}

export const calendarDate = (airDateUtc: number): string => new Date(airDateUtc).toISOString().slice(0, 10);

type Facts = { playable: boolean; preparing: boolean };

function viewerStateOf(unit: Doc<'units'>, { playable, preparing }: Facts, now: number): ViewerUnitState | null {
  if (playable) return { name: 'playable' };
  if (preparing) return { name: 'preparing' };
  if (unit.airDateUtc === undefined) return { name: 'noAirDate' };
  if (unit.airDateUtc > now) return { name: 'airs', airDate: calendarDate(unit.airDateUtc) };
  return unit.monitored ? { name: 'comingSoon' } : null;
}

export async function shownUnitOf(ctx: QueryCtx, unit: Doc<'units'>, now: number): Promise<ShownUnit | null> {
  const playable = await hasPrimary(ctx, unit);
  const state = viewerStateOf(unit, { playable, preparing: !playable && (await isPreparing(ctx, unit, now)) }, now);
  return state && { unit, state };
}

export const unitsOfWork = (ctx: QueryCtx, workId: Id<'works'>): Promise<Doc<'units'>[]> =>
  ctx.db
    .query('units')
    .withIndex('by_work', (q) => q.eq('workId', workId))
    .collect();

export async function shownAmong(ctx: QueryCtx, units: Doc<'units'>[], now: number): Promise<ShownUnit[]> {
  const shown = await Promise.all(units.map((unit) => shownUnitOf(ctx, unit, now)));
  return shown.filter((entry) => entry !== null).sort((a, b) => compareInViewerOrder(a.unit, b.unit));
}

export const shownUnitsOf = async (ctx: QueryCtx, workId: Id<'works'>, now: number): Promise<ShownUnit[]> =>
  shownAmong(ctx, await unitsOfWork(ctx, workId), now);

export const canPlay = ({ state }: ShownUnit): boolean => state.name === 'playable';

export const episodeAfter = <T extends ShownUnit>(inViewerOrder: T[], unit: Doc<'units'>): T | undefined =>
  inViewerOrder.find((entry) => !isSpecial(entry.unit) && compareInViewerOrder(entry.unit, unit) > 0);

export function nextEpisode<T extends ShownUnit>(inViewerOrder: T[], isWatched: (entry: T) => boolean): T | undefined {
  const episodes = inViewerOrder.filter(({ unit }) => !isSpecial(unit));
  const furthest = episodes.findLastIndex(isWatched);
  return furthest < 0 ? undefined : episodes.slice(furthest + 1).find((entry) => !isWatched(entry));
}
