import { ParsedRelease } from '@omnarr/contracts';
import * as fc from 'fast-check';
import { test } from 'vite-plus/test';

import { parseRelease } from '../src/index.ts';

const TOKENS = [
  'The',
  'Long',
  'Harbor',
  'S01E02',
  'S01',
  'E05',
  '2x03',
  'S01E01-E03',
  'S01-S03',
  '1071',
  '- 12',
  '(1071)',
  'v2',
  '2024.10.05',
  '2023',
  '1080p',
  '2160p',
  '720p',
  'WEB-DL',
  'WEBRip',
  'BluRay',
  'REMUX',
  'HDTV',
  'x264',
  'H.265',
  'HEVC',
  'DDP5.1',
  'Atmos',
  'DTS-X',
  'TrueHD',
  'DV',
  'HDR10+',
  '10bit',
  'MULTi',
  'GERMAN',
  'DL',
  'iT',
  'AMZN',
  'NF',
  'VOSTFR',
  'ENG.SUBS',
  'DUBBED',
  'REPACK',
  'PROPER',
  'COMPLETE',
  'Extras',
  '[SubGroup]',
  '-GRPA',
  '.mkv',
  '-Obfuscated',
  '[eztv]',
  'www.example.org -',
  '[req]',
] as const;

const UNICODE = ['é', 'ü', 'ß', 'Ō', '日本', '한국', 'Ж', '🎬', '́', '​', '\u0000', '\n', '\t', '\\', '"', '(', ')', '[', ']', '-', '.', '_', ' '] as const;
const SEPARATORS = ['.', ' ', '_', '-', '', ' - ', '.['] as const;

const partArb = fc.oneof(
  { weight: 15, arbitrary: fc.constantFrom(...TOKENS) },
  { weight: 3, arbitrary: fc.constantFrom(...UNICODE) },
  { weight: 2, arbitrary: fc.string({ minLength: 1, maxLength: 4 }) },
);

const releaseLikeArb = fc.tuple(fc.array(partArb, { minLength: 0, maxLength: 14 }), fc.constantFrom(...SEPARATORS)).map(([parts, sep]) => parts.join(sep));

const kindArb = fc.constantFrom<'series' | 'movie'>('series', 'movie');

function assertValid(title: string, kind: 'series' | 'movie'): void {
  const result = ParsedRelease.safeParse(parseRelease(title, kind));
  if (!result.success) {
    throw new Error(`${JSON.stringify(title.slice(0, 120))} (${kind}): ${result.error.issues[0]?.message}`);
  }
}

test('parseRelease never throws and always returns a valid ParsedRelease', async () => {
  await fc.assert(
    fc.property(fc.oneof({ weight: 4, arbitrary: releaseLikeArb }, { weight: 1, arbitrary: fc.string() }), kindArb, (title, kind) => {
      assertValid(title, kind);
    }),
    { numRuns: 500, seed: 1 },
  );
  const longTitle = Array.from({ length: 500 }, (_, i) => TOKENS[i % TOKENS.length]).join('.');
  assertValid(longTitle, 'series');
  assertValid(longTitle, 'movie');
});
