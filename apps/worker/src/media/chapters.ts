import type { Marker, Markers, WorkKind } from '@omnarr/contracts';

import { creditsRule, LONGEST_MARKER_SECONDS, SHORTEST_MARKER_SECONDS } from './markerRules.ts';
import type { Chapter, Timeline } from './timeline.ts';

type TitleKind = 'opening' | 'introOrColdOpen' | 'credits';

const TITLES: Readonly<Record<TitleKind, readonly string[]>> = {
  opening: [
    'opening',
    'op',
    'ncop',
    'opening credit',
    'opening credits',
    'opening title',
    'opening titles',
    'main title',
    'main titles',
    'title sequence',
    'theme song',
    'vorspann',
    'générique',
    'générique de début',
    'cabecera',
    'sigla',
    'sigla iniziale',
    'abertura',
    'オープニング',
    '오프닝',
    '片头',
    '片頭',
    'опенинг',
    'czołówka',
  ],
  introOrColdOpen: ['intro', 'introduction'],
  credits: [
    'ending',
    'ed',
    'nced',
    'credit',
    'credits',
    'the credits',
    'end credits',
    'ending credits',
    'closing credits',
    'final credits',
    'end title',
    'end titles',
    'closing',
    'outro',
    'abspann',
    'générique de fin',
    'créditos',
    'créditos finales',
    'créditos finais',
    'sigla finale',
    'titoli di coda',
    'encerramento',
    'エンディング',
    '엔딩',
    '片尾',
    'эндинг',
    'титры',
    'napisy końcowe',
  ],
};

const NUMBER = String.raw`(?:\s*\d+(?:v\d+)?)?`;
const TRAILING_WORD = String.raw`(?:\s+(?:theme|song|music|sequence|start))?`;
const BRACKETED_SONG = String.raw`\s*[/(].*`;
const DASHED_SONG = String.raw`\s+[-–—]\s.*`;

const wholeTitle = (kind: TitleKind, ...songForms: string[]) =>
  new RegExp(`^(?:${TITLES[kind].join('|')})${NUMBER}${TRAILING_WORD}(?:${songForms.join('|')})?$`, 'u');

const PATTERNS: Readonly<Record<TitleKind, RegExp>> = {
  opening: wholeTitle('opening', BRACKETED_SONG, DASHED_SONG),
  introOrColdOpen: wholeTitle('introOrColdOpen', BRACKETED_SONG),
  credits: wholeTitle('credits', BRACKETED_SONG, DASHED_SONG),
};
const MARKS_AN_END = /(?<!\p{L})end$/u;

const normalized = (title: string) =>
  title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^[\s\d.:♪-]+/u, '')
    .replace(/[\s:.]+$/u, '');

const lengthOf = ({ startSeconds, endSeconds }: Chapter) => endSeconds - startSeconds;

function splitEvenly(chapters: readonly Chapter[]): boolean {
  if (chapters.length < 3) return false;
  const lengths = chapters.slice(0, -1).map(lengthOf);
  return Math.max(...lengths) - Math.min(...lengths) <= 1;
}

const markerAt = ({ startSeconds, endSeconds }: Chapter): Marker => ({ startSeconds, endSeconds, source: 'chapters' });

export function chapterMarkers({ chapters, durationSeconds }: Pick<Timeline, 'chapters' | 'durationSeconds'>, workKind: WorkKind): Markers {
  if (splitEvenly(chapters)) return {};
  const titled = (kind: TitleKind) =>
    chapters.filter(({ title }) => {
      const name = normalized(title);
      return PATTERNS[kind].test(name) && !MARKS_AN_END.test(name);
    });
  const lasts = (chapter: Chapter, longestSeconds: number) => lengthOf(chapter) >= SHORTEST_MARKER_SECONDS && lengthOf(chapter) <= longestSeconds;

  const namedOpenings = titled('opening');
  const openings = namedOpenings.length > 0 ? namedOpenings : titled('introOrColdOpen');
  const intro = openings.find((chapter) => chapter.startSeconds <= durationSeconds / 2 && lasts(chapter, LONGEST_MARKER_SECONDS.intro));

  const { earliestStartSeconds, longestSeconds } = creditsRule(workKind, durationSeconds);
  const lastOpeningStart = openings.at(-1)?.startSeconds ?? 0;
  const credits = titled('credits').findLast(
    (chapter) => chapter.startSeconds >= earliestStartSeconds && chapter.startSeconds >= lastOpeningStart && lasts(chapter, longestSeconds),
  );
  return { ...(intro ? { intro: markerAt(intro) } : {}), ...(credits ? { credits: markerAt(credits) } : {}) };
}
