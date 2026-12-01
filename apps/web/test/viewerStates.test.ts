import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { PlayerWorkState, PlaySourceFormat, WorkKind } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { dayWords, localDate, msToNextLocalDay, shortDate } from '../lib/viewerDates';
import { isPlayable, shownState, stateBadge, titleBlock, unitSentence } from '../lib/viewerStates';

const TODAY = '2026-11-30';
const KINDS: WorkKind[] = ['series', 'movie'];

const STATES: PlayerWorkState[] = [
  { name: 'playable' },
  { name: 'preparing' },
  { name: 'comingSoon' },
  { name: 'airs', airDate: '2026-12-04' },
  { name: 'airs', airDate: '2026-11-29' },
  { name: 'noAirDate' },
  { name: 'nothingYet' },
];

describe('dates', () => {
  test("today is the Viewer's own calendar day", () => {
    expect(localDate(new Date(2026, 10, 30, 23, 59))).toBe('2026-11-30');
    expect(localDate(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  test('the day turns over at the next local midnight', () => {
    expect(msToNextLocalDay(new Date(2026, 10, 30, 23, 59))).toBe(60_000);
    expect(msToNextLocalDay(new Date(2026, 11, 31, 0, 0))).toBe(86_400_000);
  });

  test('today, tomorrow, a weekday within the week, a day this year, a day another year', () => {
    expect(['2026-11-30', '2026-12-01', '2026-12-04', '2026-12-06', '2026-12-07', '2027-12-04'].map((date) => dayWords(date, TODAY))).toEqual([
      'today',
      'tomorrow',
      'Fri 4 Dec',
      'Sun 6 Dec',
      '7 Dec',
      '4 Dec 2027',
    ]);
  });

  test('an air date in a row: the day, and the year only when it is another', () => {
    expect([shortDate('2026-11-06', TODAY), shortDate('2019-01-01', TODAY)]).toEqual(['6 Nov', '1 Jan 2019']);
  });
});

describe('the Viewer states', () => {
  test('an airs date already past reads as Coming soon; today and later keep it', () => {
    expect(shownState({ name: 'airs', airDate: '2026-11-29' }, TODAY)).toEqual({ name: 'comingSoon' });
    expect(shownState({ name: 'airs', airDate: TODAY }, TODAY)).toEqual({ name: 'airs', airDate: TODAY });
    expect(stateBadge({ name: 'airs', airDate: '2026-11-29' }, 'series', TODAY)?.label).toBe('Coming soon');
  });

  test('only Playable plays, whatever the date', () => {
    expect(STATES.filter(isPlayable)).toEqual([{ name: 'playable' }]);
  });

  test('a title page offers Play when this device plays a ready file, Preparing while one is due for it, else the state', () => {
    const readyFormat = { container: 'mp4', heightClass: 1080, video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' } } as const;
    const decodable = (format: PlaySourceFormat | null) => format !== null;
    const playable: PlayerWorkState = { name: 'playable' };
    expect(titleBlock(playable, { formats: [readyFormat], rungDue: true }, decodable)).toEqual({ name: 'play' });
    expect(titleBlock(playable, { formats: [null], rungDue: false }, decodable)).toEqual({ name: 'play' });
    expect(titleBlock(playable, { formats: [null], rungDue: true }, decodable)).toEqual({ name: 'preparingHere' });
    expect(STATES.map((state) => titleBlock(state, undefined, decodable))).toEqual(STATES.map((state) => ({ name: 'state', state })));
  });

  test("each state's badge, a movie's words where they differ, and none for Playable", () => {
    const labels = (kind: WorkKind) => STATES.map((state) => stateBadge(state, kind, TODAY)?.label);
    expect(labels('series')).toEqual([
      undefined,
      'Preparing for this device',
      'Coming soon',
      'Airs Fri 4 Dec',
      'Coming soon',
      'No air date yet',
      'No episodes yet',
    ]);
    expect(labels('movie')).toEqual([
      undefined,
      'Preparing for this device',
      'Coming soon',
      'Out Fri 4 Dec',
      'Coming soon',
      'No release date yet',
      'Not available yet',
    ]);
    expect(stateBadge({ name: 'preparing' }, 'series', TODAY)?.color).toBe('secondary');
    expect(stateBadge({ name: 'comingSoon' }, 'series', TODAY)?.color).toBe('neutral');
  });

  test("a Unit's sentence", () => {
    expect(unitSentence('S2 · E7', { name: 'airs', airDate: '2026-12-04' }, 'series', TODAY)).toBe('S2 · E7 airs Fri 4 Dec');
    expect(unitSentence('S1 · E1', { name: 'comingSoon' }, 'series', TODAY)).toBe('S1 · E1 is coming soon');
    expect(unitSentence('S2 · E7', { name: 'preparing' }, 'series', TODAY)).toBe('S2 · E7 is being prepared for this device');
    expect(unitSentence('S2 · E7', { name: 'noAirDate' }, 'series', TODAY)).toBe('S2 · E7 has no air date yet');
    expect(unitSentence('Dune', { name: 'airs', airDate: '2026-12-04' }, 'movie', TODAY)).toBe('Dune is out Fri 4 Dec');
    expect(unitSentence('Dune', { name: 'noAirDate' }, 'movie', TODAY)).toBe('Dune has no release date yet');
    expect(unitSentence('Dune', { name: 'nothingYet' }, 'movie', TODAY)).toBe('Dune is not available yet');
    expect(unitSentence('Dune', { name: 'playable' }, 'movie', TODAY)).toBeUndefined();
  });
});

const PIPELINE_WORDS =
  /\b(wanted|searching|download(ing|ed)?|import(ing|ed)?|failed|issues?|release names?|quality|codecs?|grab(bed)?|indexers?|torrents?|usenet|transcod\w*)\b/i;

const WEB = join(import.meta.dirname, '..');

const VIEWER_FILES = [
  'pages/watch/index.vue',
  'pages/watch/library.vue',
  'pages/watch/[workId]/index.vue',
  'pages/watch/[workId]/[unitId].vue',
  'layouts/player.vue',
  'composables/useViewer.ts',
  'lib/titleDetails.ts',
  ...readdirSync(join(WEB, 'lib'))
    .filter((name) => /^viewer\w*\.ts$/.test(name))
    .map((name) => `lib/${name}`),
  ...readdirSync(join(WEB, 'components/Player'))
    .filter((name) => name !== 'Screen.vue')
    .map((name) => `components/Player/${name}`),
];

const withoutImports = (source: string) => source.replace(/^import .*$/gm, ' ');

const templateText = (source: string) =>
  (source.split('<template>')[1] ?? '').replace(/\s[:@#][\w.:-]*="[^"]*"|\sv-[\w.:-]+="[^"]*"/g, ' ').replace(/\{\{[^}]*\}\}/g, ' ');

const scriptOf = (source: string) => source.split('<template>')[0] ?? '';

const stringLiterals = (source: string) => [
  ...(withoutImports(source).match(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? []),
  ...(withoutImports(scriptOf(source)).match(/"(?:[^"\\\n]|\\.)*"/g) ?? []),
];

describe('no pipeline word on a Viewer screen', () => {
  test('in any state label or sentence', () => {
    const words = KINDS.flatMap((kind) =>
      STATES.flatMap((state) => [stateBadge(state, kind, TODAY)?.label ?? '', unitSentence('S1 · E1', state, kind, TODAY) ?? '']),
    );
    expect(words.filter((word) => PIPELINE_WORDS.test(word))).toEqual([]);
  });

  test("in the text of the Viewer's pages and components, and every string their scripts build", () => {
    const offending = VIEWER_FILES.flatMap((path) => {
      const source = readFileSync(join(WEB, path), 'utf8');
      return [templateText(source), ...stringLiterals(source)].filter((text) => PIPELINE_WORDS.test(text)).map((text) => `${path}: ${text.trim()}`);
    });
    expect(offending).toEqual([]);
  });
});
