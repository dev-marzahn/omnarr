import { describe, expect, test } from 'vite-plus/test';

import { featuresOf } from '../lib/features';

describe('an unfinished feature', () => {
  test.each([
    ['a release', '100.0.2', '', false],
    ['a pre-release', '100.1.0-p1', '', false],
    ['a canary or nightly', '100.0.2+5.8607361a', '', true],
    ['an image built without a version, as the e2e stack is', '0.0.0-dev', '', true],
    ['a canary that names its channel', '100.0.2+5.8607361a', 'canary', true],
    ['a nightly that names its channel', '100.0.2+5.8607361a', 'nightly', true],
    ['the release channel, whatever the version', '100.0.2+5.8607361a', 'release', false],
  ])('in %s (%s %s): %s', (_build, omnarrVersion, omnarrChannel, shown) => {
    expect(featuresOf({ omnarrVersion, omnarrChannel }).offlineDownloads).toBe(shown);
  });
});
