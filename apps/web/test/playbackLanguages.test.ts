import { PREFERRED_LANGUAGES } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { addableLanguages, moved, removed } from '../lib/playbackLanguages';

describe('a Playback languages list', () => {
  test('offers every language not yet listed, by name', () => {
    const offered = addableLanguages(['ja', 'en']);
    expect(offered).toHaveLength(PREFERRED_LANGUAGES.length - 2);
    expect(offered.map((option) => option.value)).not.toContain('ja');
    expect(offered.slice(0, 3).map((option) => option.label)).toEqual(['Arabic', 'Chinese', 'Czech']);
  });

  test('moves a language up or down one place', () => {
    expect(moved(['ja', 'en', 'de'], 1, -1)).toEqual(['en', 'ja', 'de']);
    expect(moved(['ja', 'en', 'de'], 1, 1)).toEqual(['ja', 'de', 'en']);
    expect(moved(['ja', 'en', 'de'], 0, 1)).toEqual(['en', 'ja', 'de']);
    expect(moved(['ja', 'en', 'de'], 2, -1)).toEqual(['ja', 'de', 'en']);
  });

  test('removes one language', () => {
    expect(removed(['ja', 'en', 'de'], 1)).toEqual(['ja', 'de']);
  });
});
