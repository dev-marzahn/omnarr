import { HOME_ROW_CARDS, type PlayerHome, type PlayerLibraryRow, type PlayerRecentlyAdded, type PlayerWorkCard, type ViewerUnitState } from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { partwayMostRecently, unitCardOf, viewerWatches, watchedUnitOf, workCardOf, worksByTitle, type WatchedUnit, type Watches } from './library';
import { canPlay, nextEpisode, shownUnitOf, shownUnitsOf, type ShownUnit } from './shown';

export const HOME_WATCHED_WORKS = 2 * HOME_ROW_CARDS;
const HOME_WATCH_SCAN = 500;
export const HOME_PLAYABLE_SCAN = 1000;

const NEXT_UP_FORGOTTEN_AFTER_MS = 365 * 24 * 60 * 60 * 1000;

type Home = { ctx: QueryCtx; watches: Watches; now: number; cards: Map<Id<'works'>, Promise<PlayerWorkCard>> };

type WatchedWork = { work: Doc<'works'>; lastWatchedAt: number };

type Waiting = { work: Doc<'works'>; entry: WatchedUnit; at: number };

function cardOf(home: Home, work: Doc<'works'>): Promise<PlayerWorkCard> {
  const known = home.cards.get(work._id);
  if (known) return known;
  const card = workCardOf(home.ctx, work, home.watches, home.now);
  home.cards.set(work._id, card);
  return card;
}

async function recentlyWatchedWorks({ ctx, watches }: Home): Promise<WatchedWork[]> {
  const recent = [...watches.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, HOME_WATCH_SCAN);
  const latestByWork = new Map<Id<'works'>, number>();
  for (let start = 0; start < recent.length && latestByWork.size < HOME_WATCHED_WORKS; start += HOME_WATCHED_WORKS) {
    const batch = recent.slice(start, start + HOME_WATCHED_WORKS);
    const units = await Promise.all(batch.map((row) => ctx.db.get(row.unitId)));
    batch.forEach((row, index) => {
      const workId = units[index]?.workId;
      if (workId && !latestByWork.has(workId) && latestByWork.size < HOME_WATCHED_WORKS) latestByWork.set(workId, row.updatedAt);
    });
  }
  const works = await Promise.all([...latestByWork].map(async ([workId, lastWatchedAt]) => ({ work: await ctx.db.get(workId), lastWatchedAt })));
  return works.flatMap(({ work, lastWatchedAt }) => (work ? [{ work, lastWatchedAt }] : []));
}

const NEXT_UP_TIER: Record<ViewerUnitState['name'], number> = { playable: 0, preparing: 0, comingSoon: 1, airs: 2, noAirDate: 3 };

function inNextUpOrder(a: Waiting, b: Waiting): number {
  const [first, second] = [a.entry.state, b.entry.state];
  const tier = NEXT_UP_TIER[first.name] - NEXT_UP_TIER[second.name];
  if (tier !== 0) return tier;
  return first.name === 'airs' && second.name === 'airs' ? first.airDate.localeCompare(second.airDate) : b.at - a.at;
}

async function nextUpOf(home: Home, { work, lastWatchedAt }: WatchedWork, shown: ShownUnit[]): Promise<Waiting | undefined> {
  if (work.kind !== 'series' || lastWatchedAt < home.now - NEXT_UP_FORGOTTEN_AFTER_MS) return undefined;
  const next = nextEpisode(shown, ({ unit }) => home.watches.get(unit._id)?.watched === true);
  if (!next || next.state.name === 'noAirDate') return undefined;
  return { work, entry: await watchedUnitOf(home.ctx, next, home.watches), at: lastWatchedAt };
}

async function watchingOf(home: Home, watched: WatchedWork): Promise<{ partway?: Waiting; next?: Waiting }> {
  const shown = await shownUnitsOf(home.ctx, watched.work._id, home.now);
  const partway = await partwayMostRecently(home.ctx, shown, home.watches);
  if (partway) return { partway: { work: watched.work, entry: partway, at: partway.watchedAt } };
  return { next: await nextUpOf(home, watched, shown) };
}

async function watchingRows(home: Home): Promise<Pick<PlayerHome, 'continueWatching' | 'nextUp'>> {
  const found = await Promise.all((await recentlyWatchedWorks(home)).map((watched) => watchingOf(home, watched)));
  const cards = (rows: Waiting[]) => Promise.all(rows.slice(0, HOME_ROW_CARDS).map(({ entry, work }) => unitCardOf(home.ctx, entry, work)));
  return {
    continueWatching: await cards(found.flatMap(({ partway }) => partway ?? []).sort((a, b) => b.at - a.at)),
    nextUp: await cards(found.flatMap(({ next }) => next ?? []).sort(inNextUpOrder)),
  };
}

async function newestPlayableByWork({ ctx, now }: Home): Promise<Map<Id<'works'>, Doc<'units'>>> {
  const newest = new Map<Id<'works'>, Doc<'units'>>();
  const byFirstPlayable = ctx.db
    .query('units')
    .withIndex('by_first_playable', (q) => q.gte('firstPlayableAt', 0))
    .order('desc');
  let scanned = 0;
  for await (const unit of byFirstPlayable) {
    if (newest.size === HOME_ROW_CARDS || scanned++ === HOME_PLAYABLE_SCAN) break;
    if (newest.has(unit.workId)) continue;
    const shown = await shownUnitOf(ctx, unit, now);
    if (shown && canPlay(shown)) newest.set(unit.workId, unit);
  }
  return newest;
}

async function recentlyAdded(home: Home): Promise<PlayerRecentlyAdded[]> {
  const newest = await newestPlayableByWork(home);
  const added = await Promise.all(
    [...newest.values()].map(async (unit) => {
      const work = await home.ctx.db.get(unit.workId);
      if (!work) return [];
      const where = {
        unitId: unit._id,
        ...(unit.tmdbSeason !== undefined ? { season: unit.tmdbSeason } : {}),
        ...(unit.tmdbEpisode !== undefined ? { episode: unit.tmdbEpisode } : {}),
      };
      return [{ work: await cardOf(home, work), newest: where }];
    }),
  );
  return added.flat();
}

async function libraryRows(home: Home): Promise<PlayerLibraryRow[]> {
  const libraries = await home.ctx.db.query('libraries').collect();
  return Promise.all(
    libraries.map(async (library) => ({
      libraryId: library._id,
      kind: library.kind,
      name: library.name,
      works: await Promise.all((await worksByTitle(home.ctx, library._id)).slice(0, HOME_ROW_CARDS).map((work) => cardOf(home, work))),
    })),
  );
}

export async function playerHome(ctx: QueryCtx, viewerId: string, now: number): Promise<PlayerHome> {
  const home: Home = { ctx, watches: await viewerWatches(ctx, viewerId), now, cards: new Map() };
  const watching = await watchingRows(home);
  return { ...watching, recentlyAdded: await recentlyAdded(home), libraries: await libraryRows(home) };
}
