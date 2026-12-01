import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerHome, PlayerUnitCard } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { isHomeEmpty, recentLine, shownLibraries, stillCardTarget, stillCardText } from '../lib/viewerHome';

const WAITING: PlayerUnitCard['state'][] = [{ name: 'preparing' }, { name: 'comingSoon' }, { name: 'airs', airDate: '2026-12-04' }, { name: 'noAirDate' }];

const unitCard = (fields: Partial<PlayerUnitCard> = {}): PlayerUnitCard => ({
  unitId: 'u1' as Id<'units'>,
  kind: 'episode',
  season: 2,
  episode: 4,
  title: "Woe's Hollow",
  durationSeconds: 3000,
  watch: { watched: false, resumeSeconds: 1330 },
  state: { name: 'playable' },
  work: { workId: 'w1' as Id<'works'>, kind: 'series', title: 'Severance', year: 2022 },
  ...fields,
});

describe('the home', () => {
  test('a still card names the series and the episode, or the movie and its year', () => {
    expect(stillCardText(unitCard())).toEqual({ title: 'Severance', line: "S2 · E4 · Woe's Hollow" });
    expect(stillCardText(unitCard({ kind: 'movie', work: { workId: 'w2' as Id<'works'>, kind: 'movie', title: 'Dune', year: 2021 } }))).toEqual({
      title: 'Dune',
      line: '2021',
    });
  });

  test('Play only on a Playable card, at its resume point; any other opens its title page at that episode', () => {
    expect(stillCardTarget(unitCard())).toBe('/watch/play/u1?at=1330');
    expect(stillCardTarget(unitCard({ watch: { watched: false, resumeSeconds: null } }))).toBe('/watch/play/u1?at=0');
    for (const state of WAITING) {
      expect(stillCardTarget(unitCard({ state, watch: { watched: false, resumeSeconds: null } }))).toBe('/watch/w1?unit=u1');
    }
    const movie = unitCard({ kind: 'movie', state: { name: 'comingSoon' }, work: { workId: 'w2' as Id<'works'>, kind: 'movie', title: 'Dune' } });
    expect(stillCardTarget(movie)).toBe('/watch/w2');
  });

  const card = { workId: 'w1' as Id<'works'>, title: 'Severance', year: 2022, watch: { watched: false, progress: null }, state: { name: 'playable' as const } };
  const home = (fields: Partial<PlayerHome> = {}): PlayerHome => ({ continueWatching: [], nextUp: [], recentlyAdded: [], libraries: [], ...fields });
  const series = { libraryId: 'l1' as Id<'libraries'>, kind: 'series' as const, name: 'Series' };

  test('a recently added series names its newest episode, a movie its year', () => {
    const newest = { unitId: 'u5' as Id<'units'>, season: 2, episode: 5 };
    expect(recentLine({ work: { ...card, kind: 'series', seasons: 2 }, newest })).toBe('S2 · E5');
    expect(recentLine({ work: { ...card, kind: 'movie', durationSeconds: null }, newest: { unitId: 'u5' as Id<'units'> } })).toBe('2022');
  });

  test('is empty only when no row and no library has a card; an empty library row is hidden', () => {
    const emptyLibrary = { ...series, works: [] };
    const fullLibrary = { ...series, works: [{ ...card, kind: 'series' as const, seasons: 1 }] };
    expect(isHomeEmpty(home({ libraries: [emptyLibrary] }))).toBe(true);
    expect(isHomeEmpty(home({ libraries: [fullLibrary] }))).toBe(false);
    expect(isHomeEmpty(home({ continueWatching: [unitCard()] }))).toBe(false);
    expect(shownLibraries(home({ libraries: [emptyLibrary, fullLibrary] }))).toEqual([fullLibrary]);
  });
});
