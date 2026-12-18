import { describe, expect, test } from 'vite-plus/test';

import { COMMITTED_CATALOGUE, loadCatalogue, readMedia } from './catalogue.ts';

describe('the e2e catalogue', () => {
  test('serves each release its Matroska file', () => {
    const releases = loadCatalogue(COMMITTED_CATALOGUE);
    expect(releases.map((release) => release.entry.guid)).toEqual(['hl-s01e01', 'hl-s01e02', 'hl-s01e02-bad', 'hl-s02e02', 'hl-unclear-03']);
    const expectedMedia = ['webdl.mkv', 'two-audio.mkv', 'sample.mkv', 'cut-short.mkv', 'sample.mkv'];
    for (const [index, release] of releases.entries()) {
      expect([...release.content.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
      expect(release.content).toEqual(readMedia(expectedMedia[index]));
    }
    expect(() => readMedia('missing.mkv')).toThrow(/ENOENT/);
  });

  test('splits the small file finely enough that the damaged release is missing parts', () => {
    const [, good, bad] = loadCatalogue(COMMITTED_CATALOGUE);
    expect(good!.parts.length).toBeGreaterThanOrEqual(4);
    expect(good!.parts.some((part) => part.missing)).toBe(false);
    expect(bad!.parts.filter((part) => part.missing).length).toBeGreaterThanOrEqual(2);
  });
});
