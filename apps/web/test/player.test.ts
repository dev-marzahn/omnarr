import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitRow, PlayerWorkCard } from '@omnarr/contracts';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import {
  cardLine,
  clock,
  episodeCode,
  libraryTypeOf,
  neighbours,
  playActions,
  playerNames,
  playPath,
  progressOf,
  runtime,
  seasonsOf,
  shownWorks,
  startAt,
  timeLeft,
  viewerLibraryQuery,
  viewerLibraryState,
} from '../lib/player';

const unseen = { watched: false, progress: null };
type SeriesCard = Extract<PlayerWorkCard, { kind: 'series' }>;
type MovieCard = Extract<PlayerWorkCard, { kind: 'movie' }>;
const seriesCard = (title: string, fields: Partial<SeriesCard> = {}): SeriesCard => ({
  workId: title as Id<'works'>,
  kind: 'series',
  title,
  watch: unseen,
  state: { name: 'playable' },
  seasons: 1,
  ...fields,
});
const movieCard = (title: string, fields: Partial<MovieCard> = {}): MovieCard => ({
  workId: title as Id<'works'>,
  kind: 'movie',
  title,
  watch: unseen,
  state: { name: 'playable' },
  durationSeconds: null,
  ...fields,
});
const episode = (season: number, number: number, fields: Partial<PlayerUnitRow> = {}): PlayerUnitRow => ({
  unitId: `s${season}e${number}` as Id<'units'>,
  kind: 'episode',
  season,
  episode: number,
  durationSeconds: 3600,
  watch: { watched: false, resumeSeconds: null },
  state: { name: 'playable' },
  ...fields,
});

describe('the library in the URL', () => {
  test('reads ?q= and ?type=, falling back to All for anything unknown', () => {
    expect(viewerLibraryState({ q: 'sev', type: 'movies' })).toEqual({ q: 'sev', type: 'movies' });
    expect(viewerLibraryState({ type: 'anime' })).toEqual({ q: '', type: 'all' });
  });

  test('a type the filter picks is kept, anything else is All', () => {
    expect(libraryTypeOf('series')).toBe('series');
    expect(libraryTypeOf('anime')).toBe('all');
    expect(libraryTypeOf(undefined)).toBe('all');
  });

  test('writes only what differs from the defaults', () => {
    expect(viewerLibraryQuery({ q: '  ', type: 'all' })).toEqual({});
    expect(viewerLibraryQuery({ q: ' dune ', type: 'series' })).toEqual({ q: 'dune', type: 'series' });
  });
});

describe('shownWorks', () => {
  const series = [seriesCard('The Bear'), seriesCard('Severance')];
  const movies = [movieCard('Arrival'), movieCard('Dune: Part Two')];

  test('All mixes both, sorted by title with a leading "The" ignored', () => {
    expect(shownWorks(series, movies, { q: '', type: 'all' }).map((work) => work.title)).toEqual(['Arrival', 'The Bear', 'Dune: Part Two', 'Severance']);
  });

  test('matches any part of the title, ignoring case, within the chosen type', () => {
    expect(shownWorks(series, movies, { q: 'AR', type: 'all' }).map((work) => work.title)).toEqual(['Arrival', 'The Bear', 'Dune: Part Two']);
    expect(shownWorks(series, movies, { q: 'ar', type: 'series' }).map((work) => work.title)).toEqual(['The Bear']);
  });
});

describe('times', () => {
  test('a runtime in minutes and hours', () => {
    expect([runtime(59 * 60), runtime(3600), runtime(102 * 60), runtime(3 * 3600 + 10)]).toEqual(['59 min', '1 h', '1 h 42 min', '3 h']);
    expect(runtime(2)).toBe('1 min');
  });

  test('a clock formats non-negative seconds with hours only when needed, and clamps negative values to 0:00', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 3599 }), (seconds) => {
        expect(clock(seconds)).toMatch(/^\d{1,2}:\d{2}$/);
      }),
    );
    await fc.assert(
      fc.property(fc.integer({ min: 3600, max: 360_000 }), (seconds) => {
        expect(clock(seconds)).toMatch(/^\d+:\d{2}:\d{2}$/);
      }),
    );
    await fc.assert(
      fc.property(fc.integer({ min: -10_000, max: -1 }), (seconds) => {
        expect(clock(seconds)).toBe('0:00');
      }),
    );
    expect([clock(1510), clock(3723)]).toEqual(['25:10', '1:02:03']);
  });

  test("time left from the resume point, and none when nothing's partway or the duration is unknown", () => {
    expect(timeLeft({ watched: false, resumeSeconds: 1500 }, 3600)).toBe('35 min left');
    expect(timeLeft({ watched: false, resumeSeconds: null }, 3600)).toBeUndefined();
    expect(timeLeft({ watched: false, resumeSeconds: 1500 }, null)).toBeUndefined();
    expect(progressOf({ watched: false, resumeSeconds: 900 }, 3600)).toBe(0.25);
  });
});

describe('lines', () => {
  test("a card's line: the year with seasons, or with the runtime", () => {
    expect(cardLine(seriesCard('Andor', { year: 2022, seasons: 2 }))).toBe('2022 · 2 seasons');
    expect(cardLine(seriesCard('Shōgun', { year: 2024, seasons: 1 }))).toBe('2024 · 1 season');
    expect(cardLine(movieCard('Arrival', { year: 2016, durationSeconds: 116 * 60 }))).toBe('2016 · 1 h 56 min');
    expect(cardLine(movieCard('Untitled'))).toBe('');
  });

  test('an episode code', () => {
    expect(episodeCode({ season: 1, episode: 3 })).toBe('S1 · E3');
  });
});

describe('what the Player names', () => {
  const work = { workId: 'w' as Id<'works'>, title: 'Harbour Lights', year: 2024 };
  const pilot = { ...episode(1, 1, { title: 'Pilot' }), work: { ...work, kind: 'series' as const } };
  const movie = { title: undefined, work: { ...work, kind: 'movie' as const } };

  test('an episode or movie that left the library is named by its download', () => {
    expect(playerNames(null, pilot)).toEqual({ title: 'Pilot', workTitle: 'Harbour Lights', context: 'Harbour Lights · S1 · E1' });
    expect(playerNames(null, movie)).toEqual({ title: 'Harbour Lights', workTitle: 'Harbour Lights', context: '2024' });
  });

  test("the library's name wins over the one stored with the download", () => {
    expect(playerNames({ ...pilot, title: 'The Pilot' }, pilot).title).toBe('The Pilot');
  });
});

describe('playActions', () => {
  test('Play from the start when nothing is partway', () => {
    expect(playActions({ watched: true, resumeSeconds: null })).toEqual({ main: { label: 'Play', icon: 'i-lucide-play', at: 0 } });
    expect(playActions({ watched: false, resumeSeconds: null }, 'S1 · E4').main.label).toBe('Play S1 · E4');
  });

  test('Resume from the point, with Start over beside it', () => {
    const { main, startOver } = playActions({ watched: false, resumeSeconds: 2530 });
    expect(main).toEqual({ label: 'Resume from 42:10', icon: 'i-lucide-play', at: 2530 });
    expect(startOver?.at).toBe(0);
    expect(playActions({ watched: false, resumeSeconds: 2530 }, 'S1 · E3').main.label).toBe('Resume from 42:10');
  });

  test('the Player is opened at whole seconds, round-tripping non-negative starts and clamping invalid ones to 0', async () => {
    expect(playPath('u1', 2530.7)).toBe('/watch/play/u1?at=2530');
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000 }), fc.double({ min: 0, max: 0.999, noNaN: true }), (whole, frac) => {
        const url = new URL(playPath('u1', whole + frac), 'http://x');
        expect(url.pathname).toBe('/watch/play/u1');
        expect(startAt({ at: url.searchParams.get('at') ?? undefined })).toBe(whole);
      }),
    );
    await fc.assert(
      fc.property(fc.integer({ min: -10_000, max: -1 }), (neg) => {
        expect(startAt({ at: String(neg) })).toBe(0);
      }),
    );
    expect([startAt({ at: 'x' }), startAt({})]).toEqual([0, 0]);
  });
});

describe('episodes', () => {
  const units = [episode(1, 1), episode(1, 2), episode(2, 1)];

  test('the seasons with a shown episode, in order with Specials last', () => {
    expect(seasonsOf([episode(2, 1), episode(0, 1), episode(1, 2), episode(2, 2)])).toEqual([1, 2, 0]);
  });

  test('the episodes before and after, across seasons', () => {
    expect(neighbours(units, 's1e2')).toEqual({ previous: units[0], next: units[2] });
    expect(neighbours(units, 's1e1').previous).toBeUndefined();
    expect(neighbours(units, 'gone')).toEqual({});
  });
});
