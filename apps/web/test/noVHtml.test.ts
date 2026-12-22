// The app renders untrusted text (release titles, TMDB overviews, file
// names), so no template in apps/web uses `v-html`. oxlint doesn't read Vue
// templates, so this test is the rule.
import { expect, test } from 'vite-plus/test';

import { vueFiles } from './vueFiles';

test('no .vue file uses v-html', () => {
  const files = vueFiles();
  expect(files.length).toBeGreaterThan(20);
  expect(files.filter(({ source }) => /\bv-html\b/.test(source)).map(({ name }) => name)).toEqual([]);
});
