import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitRow, PlayerWorkCard, PlaySubtitle } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import {
  cardLine,
  clock,
  episodeCode,
  libraryTypeOf,
  neighbours,
  playActions,
  playPath,
  progressOf,
  runtime,
  seasonsOf,
  shownWorks,
  shownSubtitle,
  startAt,
  timeLeft,
  viewerLibraryQuery,
  viewerLibraryState,
  workMeta,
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

  test('a clock with hours only when there are some', () => {
    expect([clock(1510), clock(3723), clock(-3)]).toEqual(['25:10', '1:02:03', '0:00']);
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

  test("a Work's meta: a series gives its seasons and counts its episodes, a movie its runtime", () => {
    const detail = { units: [episode(1, 1), episode(1, 2), episode(2, 1)], nextUnitId: 's1e1' as Id<'units'>, details: { genres: [], cast: [], crew: [] } };
    expect(workMeta({ ...seriesCard('Severance', { year: 2022, seasons: 2 }), ...detail })).toEqual(['2022', '2 seasons', '3 episodes']);
    expect(workMeta({ ...movieCard('Arrival', { year: 2016, durationSeconds: 7200 }), ...detail })).toEqual(['2016', '2 h']);
  });

  test('an episode code', () => {
    expect(episodeCode({ season: 1, episode: 3 })).toBe('S1 E3');
  });
});

describe('playActions', () => {
  test('Play from the start when nothing is partway', () => {
    expect(playActions({ watched: true, resumeSeconds: null })).toEqual({ main: { label: 'Play', icon: 'i-lucide-play', at: 0 } });
    expect(playActions({ watched: false, resumeSeconds: null }, 'S1 E4').main.label).toBe('Play S1 E4');
  });

  test('Resume from the point, with Start over beside it', () => {
    const { main, startOver } = playActions({ watched: false, resumeSeconds: 2530 });
    expect(main).toEqual({ label: 'Resume from 42:10', icon: 'i-lucide-play', at: 2530 });
    expect(startOver?.at).toBe(0);
    expect(playActions({ watched: false, resumeSeconds: 2530 }, 'S1 E3').main.label).toBe('Resume S1 E3');
  });

  test('the Player is opened at whole seconds, and reads only a positive start back', () => {
    expect(playPath('u1', 2530.7)).toBe('/watch/play/u1?at=2530');
    expect([startAt({ at: '2530' }), startAt({ at: '-4' }), startAt({ at: 'x' }), startAt({})]).toEqual([2530, 0, 0, 0]);
  });
});

describe('episodes', () => {
  const units = [episode(1, 1), episode(1, 2), episode(2, 1)];

  test('the seasons with a playable episode, in order', () => {
    expect(seasonsOf([episode(2, 1), episode(0, 1), episode(2, 2)])).toEqual([0, 2]);
  });

  test('the episodes before and after, across seasons', () => {
    expect(neighbours(units, 's1e2')).toEqual({ previous: units[0], next: units[2] });
    expect(neighbours(units, 's1e1').previous).toBeUndefined();
    expect(neighbours(units, 'gone')).toEqual({});
  });
});

describe('the Player', () => {
  const track = (fields: Partial<PlaySubtitle>): PlaySubtitle => ({ url: 'u', label: 'English', default: false, forced: false, ...fields });

  test('shows the default text track, else a forced one', () => {
    expect(shownSubtitle([track({ label: 'forced', forced: true }), track({ label: 'default', default: true })])?.label).toBe('default');
    expect(shownSubtitle([track({}), track({ label: 'forced', forced: true })])?.label).toBe('forced');
  });

  test('offers no plain text track', () => {
    expect(shownSubtitle([track({ label: 'English' }), track({ label: 'German' })])).toBeUndefined();
    expect(shownSubtitle([])).toBeUndefined();
  });
});
