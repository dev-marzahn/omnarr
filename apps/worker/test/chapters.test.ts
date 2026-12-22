import type { WorkKind } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { chapterMarkers } from '../src/media/chapters.ts';

type Titled = readonly [startSeconds: number, title: string];

const EPISODE_SECONDS = 1440;

function markersOf(titled: readonly Titled[], { durationSeconds = EPISODE_SECONDS, workKind = 'series' as WorkKind } = {}) {
  const chapters = titled.map(([startSeconds, title], index) => ({ startSeconds, endSeconds: titled[index + 1]?.[0] ?? durationSeconds, title }));
  return chapterMarkers({ chapters, durationSeconds }, workKind);
}

const introTitled = (title: string) =>
  markersOf([
    [0, title],
    [90, 'Part A'],
  ]).intro;
const creditsTitled = (title: string) =>
  markersOf([
    [0, 'Part A'],
    [1320, title],
    [1410, 'Preview'],
  ]).credits;

describe('chapter titles', () => {
  test.each([
    'Opening',
    'OP',
    'OP2',
    'NCOP',
    'Intro:',
    'Intro Start',
    'Introduction',
    '01 Intro',
    '♪ OP',
    'Opening Theme',
    'Opening Credits/Skyfall',
    'Opening - Koi Kaze',
    'Opening (Song)',
    '1. Main Titles',
    'Title Sequence',
    'Theme Song',
    'Abertura',
    'Générique de début',
    'オープニング',
    '片頭',
    'опенинг',
  ])('%s is an intro', (title) => {
    expect(introTitled(title)).toEqual({ startSeconds: 0, endSeconds: 90, source: 'chapters' });
    expect(creditsTitled(title)).toBeUndefined();
  });

  test.each([
    'End Credits',
    'Ending',
    'ED1v2',
    'ED - Song',
    'Credits:',
    'The Credits',
    'END CREDITS',
    'End Titles',
    'Closing',
    'Outro',
    'Abspann',
    'Générique de fin',
    'Créditos finales',
    'エンディング',
    'титры',
    'Napisy końcowe',
  ])('%s is credits', (title) => {
    expect(creditsTitled(title)).toEqual({ startSeconds: 1320, endSeconds: 1410, source: 'chapters' });
    expect(introTitled(title)).toBeUndefined();
  });

  test.each([
    'Opening Night',
    'Grand Opening',
    'Introduction to Tosca',
    'Photo Op',
    'Happy Ending',
    'Ed Gein',
    'ED-209',
    'Credit Card',
    'Intro End',
    'Opening: End',
    'Credits: End',
    'Credits - End',
    'Intro - What is the drama about?',
    'Prologue',
    'アバン',
    'Part B',
    'Episode',
    'Recap',
    'Previously on',
    'Next Episode',
    'Chapter 01',
    '00:05:00.000',
    '',
  ])('"%s" is neither', (title) => {
    expect(introTitled(title)).toBeUndefined();
    expect(creditsTitled(title)).toBeUndefined();
  });
});

describe('where a chapter counts', () => {
  test('evenly split chapters give nothing, whatever they are called', () => {
    expect(
      markersOf(
        [
          [0, 'Opening'],
          [120, 'Part A'],
          [240.4, 'Part B'],
          [360, 'Ending'],
        ],
        { durationSeconds: 400 },
      ),
    ).toEqual({});
  });

  test('beside an opening, the intro is the cold open, even when the opening is too short to skip', () => {
    expect(
      markersOf([
        [0, 'Intro'],
        [100, 'Opening'],
        [190, 'Episode'],
      ]).intro,
    ).toMatchObject({ startSeconds: 100, endSeconds: 190 });
    expect(
      markersOf([
        [0, 'Intro'],
        [100, 'Opening'],
        [110, 'Episode'],
      ]).intro,
    ).toBeUndefined();
  });

  test.each([
    ['shorter than 15 s', 0, 14],
    ['longer than 150 s', 0, 151],
    ["past the file's middle", 721, 811],
  ])('an intro %s is refused', (_, start, end) => {
    expect(
      markersOf([
        [start, 'Opening'],
        [end, 'Episode'],
      ]).intro,
    ).toBeUndefined();
  });

  test("an episode's credits start in its last 450 s; a film's in its last quarter, and may last 900 s", () => {
    const longFile = (creditsAt: number) =>
      [
        [0, 'Part A'],
        [creditsAt, 'Credits'],
      ] as const;
    expect(markersOf(longFile(6700), { durationSeconds: 7200 })).toEqual({});
    expect(markersOf(longFile(6800), { durationSeconds: 7200 }).credits).toMatchObject({ startSeconds: 6800 });
    expect(markersOf(longFile(6350), { durationSeconds: 7200, workKind: 'movie' }).credits).toMatchObject({ startSeconds: 6350, endSeconds: 7200 });
    expect(markersOf(longFile(6250), { durationSeconds: 7200, workKind: 'movie' })).toEqual({});
  });
});

describe('a file of several episodes', () => {
  test('gets its first opening and its last ending', () => {
    expect(
      markersOf(
        [
          [0, 'Opening'],
          [90, 'Episode'],
          [1330, 'Ending'],
          [1440, 'Opening'],
          [1530, 'Episode'],
          [2770, 'Ending'],
        ],
        { durationSeconds: 2880 },
      ),
    ).toEqual({
      intro: { startSeconds: 0, endSeconds: 90, source: 'chapters' },
      credits: { startSeconds: 2770, endSeconds: 2880, source: 'chapters' },
    });
  });

  test("never gets an earlier episode's ending when the last one has no chapter for it", () => {
    const shortEpisodes = [0, 300, 600, 900, 1200].flatMap((at): Titled[] => [
      [at, 'Opening'],
      [at + 30, 'Episode'],
      ...(at < 1200 ? [[at + 270, 'Ending'] as const] : []),
    ]);
    expect(markersOf(shortEpisodes, { durationSeconds: 1500 }).credits).toBeUndefined();
  });
});
