import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerWork, TitleDetails } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { castCharacter, certificationLabel, crewLine, episodeFacts, genresLine, titleFacts } from '../lib/titleDetails';

const NO_DETAILS: TitleDetails = { genres: [], cast: [], crew: [] };

const seriesWork = (fields: Partial<Extract<PlayerWork, { kind: 'series' }>> = {}): PlayerWork => ({
  workId: 'w1' as Id<'works'>,
  kind: 'series',
  title: 'Severance',
  year: 2022,
  seasons: 2,
  watch: { watched: false, progress: null },
  state: { name: 'playable' },
  units: [],
  details: { ...NO_DETAILS, runtimeMin: 50 },
  ...fields,
});

const movieWork = (fields: Partial<Extract<PlayerWork, { kind: 'movie' }>> = {}): PlayerWork => ({
  workId: 'w2' as Id<'works'>,
  kind: 'movie',
  title: 'Dune: Part Two',
  year: 2024,
  durationSeconds: 9960,
  watch: { watched: false, progress: null },
  state: { name: 'playable' },
  units: [],
  details: NO_DETAILS,
  ...fields,
});

describe('title details', () => {
  test("a series' facts: its years, open while it runs, its seasons and its usual runtime", () => {
    expect(titleFacts(seriesWork())).toEqual(['2022–', '2 seasons', '50 min']);
    expect(titleFacts(seriesWork({ endYear: 2025 }))).toEqual(['2022–2025', '2 seasons', '50 min']);
    expect(titleFacts(seriesWork({ endYear: 2022, seasons: 1 }))).toEqual(['2022', '1 season', '50 min']);
    expect(titleFacts(seriesWork({ year: undefined, details: NO_DETAILS }))).toEqual(['2 seasons']);
  });

  test("a movie's facts: its year and TMDB's runtime, else its file's", () => {
    expect(titleFacts(movieWork({ details: { ...NO_DETAILS, runtimeMin: 166 } }))).toEqual(['2024', '2 h 46 min']);
    expect(titleFacts(movieWork())).toEqual(['2024', '2 h 46 min']);
    expect(titleFacts(movieWork({ durationSeconds: null }))).toEqual(['2024']);
  });

  test('the certification with its country, the genres, and who made it; each left out when TMDB has none', () => {
    const details: TitleDetails = {
      ...NO_DETAILS,
      genres: ['Drama', 'Mystery'],
      certification: { country: 'US', rating: 'TV-MA' },
      crew: [
        { job: 'creator', name: 'Dan Erickson' },
        { job: 'director', name: 'Ben Stiller' },
      ],
    };
    expect(certificationLabel(details)).toBe('TV-MA · US');
    expect(genresLine(details)).toBe('Drama · Mystery');
    expect(crewLine('series', details)).toEqual({ label: 'Created by', names: 'Dan Erickson' });
    expect(crewLine('movie', details)).toEqual({ label: 'Directed by', names: 'Ben Stiller' });
    expect([certificationLabel(NO_DETAILS), genresLine(NO_DETAILS), crewLine('series', NO_DETAILS)]).toEqual([undefined, undefined, undefined]);
  });

  test('a cast character is prefixed with "as", and absent when TMDB has none', () => {
    expect(castCharacter('Arthur Penrose')).toBe('as Arthur Penrose');
    expect(castCharacter(undefined)).toBeUndefined();
    expect(castCharacter('')).toBe('');
  });
});

describe("an episode's facts line", () => {
  const TODAY = '2026-12-01';
  const episode = { durationSeconds: 3180, airDate: '2026-11-06' };
  const NO_BREAK_SPACE = String.fromCodePoint(0xa0);
  const shown = (unit: Parameters<typeof episodeFacts>[0]) => episodeFacts(unit, TODAY).map((part) => part.replaceAll(NO_BREAK_SPACE, ' '));

  test('runtime, air date and the time left, each part kept whole', () => {
    expect(shown({ ...episode, watch: { watched: false, resumeSeconds: 1320 } })).toEqual(['53 min', '6 Nov', '31 min left']);
    expect(episodeFacts({ ...episode, watch: { watched: false, resumeSeconds: 1320 } }, TODAY).every((part) => !part.includes(' '))).toBe(true);
  });

  test('a watched episode being watched again shows no time left, since Watched takes its place', () => {
    expect(shown({ ...episode, watch: { watched: true, resumeSeconds: 1320 } })).toEqual(['53 min', '6 Nov']);
  });
});
