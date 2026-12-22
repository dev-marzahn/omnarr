import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import { features, featuresOf } from '../lib/features';

afterEach(() => vi.unstubAllEnvs());

describe('an unfinished feature', () => {
  test.each([
    ['a release', '100.0.2', false],
    ['a pre-release', '100.1.0-p1', false],
    ['a canary or nightly', '100.0.2+5.8607361a', true],
    ['an image built without a version, as the e2e stack is', '0.0.0-dev', true],
    ['a production build that was told no version', undefined, false],
  ])('in %s (%s): %s', (_build, version, shown) => {
    expect(featuresOf(version).offlineDownloads).toBe(shown);
  });

  test('shows in a development build', () => {
    expect(features.offlineDownloads).toBe(true);
  });

  test.each([
    ['a release', '100.0.2', false],
    ['a canary', '100.0.2+5.8607361a', true],
  ])('follows the version compiled into %s image (%s): %s', async (_image, version, shown) => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_OMNARR_VERSION', version);
    vi.resetModules();
    const built = await import('../lib/features');
    expect(built.features.offlineDownloads).toBe(shown);
  });
});
