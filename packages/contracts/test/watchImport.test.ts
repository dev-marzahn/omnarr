import { describe, expect, test } from 'vite-plus/test';

import {
  type JellyfinWatchCandidate,
  JobPayload,
  JobResult,
  pickNewerJellyfinCandidate,
  shouldReplaceOmnarrWatch,
  suggestViewerForJellyfinUser,
  WatchImportPayload,
  WatchImportResult,
} from '../src/index.ts';

describe('watchImport contracts', () => {
  test('payload and result schemas round-trip through JobPayload and JobResult', () => {
    const inspectPayload = WatchImportPayload.parse({ class: 'watchImport', action: 'inspect' });
    expect(JobPayload.parse(inspectPayload)).toEqual(inspectPayload);

    const importPayload = WatchImportPayload.parse({ class: 'watchImport', action: 'import', mapping: { jf1: 'v1' } });
    expect(JobPayload.parse(importPayload)).toEqual(importPayload);

    const readyResult = WatchImportResult.parse({
      class: 'watchImport',
      action: 'inspect',
      result: {
        outcome: 'ready',
        lastModifiedAt: 1_700_000_000_000,
        users: [{ id: 'jf1', username: 'Anna', isAdmin: false, resumeCount: 2, watchedCount: 10 }],
      },
    });
    expect(JobResult.parse(readyResult)).toEqual(readyResult);

    const unreadable = WatchImportResult.parse({
      class: 'watchImport',
      action: 'import',
      result: {
        outcome: 'unreadable',
        reason: 'Database is locked.',
      },
    });
    expect(JobResult.parse(unreadable)).toEqual(unreadable);
  });

  test('pickNewerJellyfinCandidate prefers later date, then watched, then further position', () => {
    const older = { lastPlayedAt: 1000, watched: true, positionSeconds: 900 };
    const newer = { lastPlayedAt: 2000, watched: false, positionSeconds: 100 };
    expect(pickNewerJellyfinCandidate(older, newer)).toBe(newer);
    expect(pickNewerJellyfinCandidate(newer, older)).toBe(newer);

    const noDate: JellyfinWatchCandidate = { lastPlayedAt: null, watched: true, positionSeconds: 900 };
    const withDate: JellyfinWatchCandidate = { lastPlayedAt: 1000, watched: false, positionSeconds: 50 };
    expect(pickNewerJellyfinCandidate(noDate, withDate)).toBe(withDate);
    expect(pickNewerJellyfinCandidate(withDate, noDate)).toBe(withDate);

    const tiedUnwatched = { lastPlayedAt: 2000, watched: false, positionSeconds: 900 };
    const tiedWatched = { lastPlayedAt: 2000, watched: true, positionSeconds: 100 };
    expect(pickNewerJellyfinCandidate(tiedUnwatched, tiedWatched)).toBe(tiedWatched);
    expect(pickNewerJellyfinCandidate(tiedWatched, tiedUnwatched)).toBe(tiedWatched);

    const tiedShorter = { lastPlayedAt: 2000, watched: false, positionSeconds: 100 };
    const tiedFurther = { lastPlayedAt: 2000, watched: false, positionSeconds: 400 };
    expect(pickNewerJellyfinCandidate(tiedShorter, tiedFurther)).toBe(tiedFurther);
    expect(pickNewerJellyfinCandidate(tiedFurther, tiedShorter)).toBe(tiedFurther);
  });

  test('shouldReplaceOmnarrWatch replaces only when strictly newer, keeping ties', () => {
    expect(shouldReplaceOmnarrWatch(null, null)).toBe(true);
    expect(shouldReplaceOmnarrWatch(1000, null)).toBe(true);
    expect(shouldReplaceOmnarrWatch(2000, 1000)).toBe(true);
    expect(shouldReplaceOmnarrWatch(1000, 1000)).toBe(false);
    expect(shouldReplaceOmnarrWatch(900, 1000)).toBe(false);
    expect(shouldReplaceOmnarrWatch(null, 0)).toBe(false);
    expect(shouldReplaceOmnarrWatch(1, 0)).toBe(true);
  });

  test('suggestViewerForJellyfinUser matches admin to admin and exact name ignoring case and surrounding spaces', () => {
    const viewers = [
      { id: 'admin-1', username: 'Owner', role: 'admin' as const },
      { id: 'v-anna', username: 'Anna', role: 'viewer' as const },
      { id: 'v-annab', username: 'Anna B', role: 'viewer' as const },
    ];
    expect(suggestViewerForJellyfinUser({ username: 'jellyfin-root', isAdmin: true }, viewers)).toBe('admin-1');
    expect(suggestViewerForJellyfinUser({ username: '  anna ', isAdmin: false }, viewers)).toBe('v-anna');
    expect(suggestViewerForJellyfinUser({ username: 'Ann', isAdmin: false }, viewers)).toBeNull();
    expect(suggestViewerForJellyfinUser({ username: 'Guest', isAdmin: false }, viewers)).toBeNull();
  });
});
