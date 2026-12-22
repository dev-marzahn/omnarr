import { describe, expect, test } from 'vite-plus/test';

import { buildCaps } from '../../src/sites/caps.ts';
import { loadDefinition } from '../../src/sites/definition.ts';
import { LANTERN_YML, variant } from './fixtures.ts';

const TV_MODE = 'tv-search: [q, season, ep]';

function tvSearchParams(yml: string) {
  const loaded = loadDefinition(yml);
  if (!loaded.ok) throw new Error(`${loaded.reason}: ${loaded.detail}`);
  return buildCaps(loaded.definition, 0).searchModes.find(({ mode }) => mode === 'tv-search')?.supportedParams;
}

describe('caps.allowtvsearchimdb', () => {
  test.each([
    ['true', '\n  allowtvsearchimdb: true'],
    ['false', '\n  allowtvsearchimdb: false'],
    ['absent', ''],
  ])('%s: only the tv-search mode decides whether an episode search takes an IMDb id', (_, key) => {
    const withTvMode = (mode: string) => variant(variant(LANTERN_YML, TV_MODE, mode), '\n  modes:', `${key}\n  modes:`);
    expect(tvSearchParams(withTvMode('tv-search: [q, season, ep, imdbid]'))).toEqual(['q', 'season', 'ep', 'imdbid']);
    expect(tvSearchParams(withTvMode(TV_MODE))).toEqual(['q', 'season', 'ep']);
  });
});
