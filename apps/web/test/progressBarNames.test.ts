import { expect, test } from 'vite-plus/test';

import { vueFiles } from './vueFiles';

const openingTags = (component: string): { name: string; tag: string }[] => {
  const openingTag = new RegExp(`<${component}\\b(?:"[^"]*"|[^">])*>`, 'g');
  return vueFiles().flatMap(({ name, source }) => [...source.matchAll(openingTag)].map(([tag]) => ({ name, tag })));
};

test('every progress bar is named on the element a screen reader reads, not the one around it', () => {
  const bars = openingTags('UProgress');
  expect(bars.length).toBeGreaterThan(5);
  expect(bars.filter(({ tag }) => !tag.includes(':get-value-label=') || tag.includes('aria-label'))).toEqual([]);
});

test('every DownloadProgress is given the name of its bar', () => {
  const callers = openingTags('DownloadProgress');
  expect(callers.length).toBeGreaterThan(5);
  expect(callers.filter(({ tag }) => !tag.includes(':name='))).toEqual([]);
});
