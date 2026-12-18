import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { MetadataHit } from '../src/dto/metadata.ts';
import { Ordering } from '../src/library.ts';

describe('Ordering', () => {
  test('accepts scene, tvdb, absolute and anidb:<digits>', async () => {
    for (const ordering of ['scene', 'tvdb', 'absolute']) {
      expect(Ordering.safeParse(ordering).success, ordering).toBe(true);
    }
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 999_999 }), (id) => {
        expect(Ordering.safeParse(`anidb:${id}`).success).toBe(true);
      }),
      { numRuns: 40, seed: 1 },
    );
  });

  test('rejects malformed anidb orderings', async () => {
    for (const ordering of ['anidb:', 'anidb:x', 'anidb:12a', 'anidb']) {
      expect(Ordering.safeParse(ordering).success, ordering).toBe(false);
    }
    await fc.assert(
      fc.property(
        fc
          .string({ minLength: 1 })
          .filter((s) => !/^\d+$/.test(s))
          .map((s) => `anidb:${s}`),
        (ordering) => {
          expect(Ordering.safeParse(ordering).success).toBe(false);
        },
      ),
      { numRuns: 40, seed: 1 },
    );
  });
});

describe('MetadataHit', () => {
  const hit = { tmdbId: '900002', kind: 'series', title: 'Star Lantern', numberingScheme: 'anime' };

  test('requires the reason for its numbering suggestion', () => {
    expect(MetadataHit.safeParse(hit).success).toBe(false);
    expect(MetadataHit.safeParse({ ...hit, numberingReason: 'animeLists' }).success).toBe(true);
  });
});
