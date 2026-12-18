import { PREFERRED_LANGUAGES } from '@omnarr/contracts';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { addableLanguages, moved, removed } from '../lib/playbackLanguages';

describe('a Playback languages list', () => {
  test('offers every language not yet listed, by name', () => {
    const offered = addableLanguages(['ja', 'en']);
    expect(offered).toHaveLength(PREFERRED_LANGUAGES.length - 2);
    expect(offered.map((option) => option.value)).not.toContain('ja');
    expect(offered.slice(0, 3).map((option) => option.label)).toEqual(['Arabic', 'Chinese', 'Czech']);
  });

  test('moves a language up or down one place without losing or duplicating items', async () => {
    const moveCase = fc
      .tuple(fc.uniqueArray(fc.constantFrom(...PREFERRED_LANGUAGES), { minLength: 2, maxLength: 6 }), fc.constantFrom(-1 as const, 1 as const))
      .chain(([list, delta]) =>
        fc
          .integer({
            min: delta === -1 ? 1 : 0,
            max: delta === -1 ? list.length - 1 : list.length - 2,
          })
          .map((index) => ({ list, index, delta })),
      );
    await fc.assert(
      fc.property(moveCase, ({ list, index, delta }) => {
        const target = index + delta;
        const next = moved(list, index, delta);
        expect(next).toHaveLength(list.length);
        expect(new Set(next)).toEqual(new Set(list));
        expect(next[target]).toBe(list[index]);
        expect(next[index]).toBe(list[target]);
      }),
    );
  });

  test('removes one language', () => {
    expect(removed(['ja', 'en', 'de'], 1)).toEqual(['ja', 'de']);
  });
});
