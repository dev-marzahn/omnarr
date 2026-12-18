import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Id } from '@omnarr/backend/dataModel';
import type { ViewerDto, WatchImportRun, WatchImportStatusResponse, WatchImportUserRow, WatchImportUsersResponse } from '@omnarr/contracts';
import * as fc from 'fast-check';
import { describe, expect, test, vi } from 'vite-plus/test';

import { activeNav } from '../lib/nav';
import { routeFor } from '../lib/routing';
import {
  createWatchImportInspector,
  effectiveMapping,
  formatImportedAt,
  formatUserCounts,
  groupUnmatchedByReason,
  hideNoticeForSession,
  isNoticeHiddenForSession,
  isSameMappingRerun,
  mappingPickerGroups,
  mappingSummary,
  mergedNotesByUser,
  progressPercent,
  selectedPickerChoice,
  showWatchImportNotice,
  startErrorText,
  stoppedTitle,
  WATCH_IMPORT_DELETE_VOLUMES_CMD,
  WATCH_IMPORT_PATH,
  watchImportCardState,
  watchImportPageState,
} from '../lib/watchImport';

const JOB_ID = 'job_1' as Id<'jobs'>;

const VIEWERS: ViewerDto[] = [
  { id: 'v-admin', username: 'admin', role: 'admin', createdAt: 1 },
  { id: 'v-anna', username: 'anna', role: 'viewer', createdAt: 2 },
  { id: 'v-ben', username: 'ben', role: 'viewer', createdAt: 3 },
];

const USERS: WatchImportUserRow[] = [
  {
    id: 'jf-1',
    username: 'Admin',
    isAdmin: true,
    resumeCount: 14,
    watchedCount: 312,
    suggestedViewerId: 'v-admin',
    mappedViewerId: 'v-admin',
    usingSuggestion: true,
  },
  {
    id: 'jf-2',
    username: 'Anna',
    isAdmin: false,
    resumeCount: 5,
    watchedCount: 40,
    suggestedViewerId: 'v-anna',
    mappedViewerId: 'v-anna',
    usingSuggestion: true,
  },
  {
    id: 'jf-3',
    username: 'Living room',
    isAdmin: false,
    resumeCount: 2,
    watchedCount: 10,
    suggestedViewerId: null,
    mappedViewerId: null,
    usingSuggestion: false,
  },
  {
    id: 'jf-4',
    username: 'Guest',
    isAdmin: false,
    resumeCount: 0,
    watchedCount: 0,
    suggestedViewerId: null,
    mappedViewerId: null,
    usingSuggestion: false,
  },
];

const READY_SOURCE: WatchImportStatusResponse['source'] = {
  status: 'ready',
  lastModifiedAt: new Date(2026, 11, 2, 12, 0).getTime(),
  checkedAt: new Date(2026, 11, 8, 12, 0).getTime(),
  users: USERS.map(({ id, username, isAdmin, resumeCount, watchedCount }) => ({ id, username, isAdmin, resumeCount, watchedCount })),
};

const DONE_RUN: WatchImportRun = {
  jobId: JOB_ID,
  state: 'done',
  startedAt: new Date(2026, 11, 8, 14, 0).getTime(),
  finishedAt: new Date(2026, 11, 8, 14, 2).getTime(),
  processed: 864,
  total: 864,
  viewers: [
    { viewerId: 'v-admin', resumeImported: 14, watchedImported: 312, keptOmnarr: 5 },
    { viewerId: 'v-anna', resumeImported: 13, watchedImported: 428, keptOmnarr: 7 },
  ],
  unmatched: [],
  unmatchedTotal: 0,
};

const RUNNING_RUN: WatchImportRun = {
  ...DONE_RUN,
  state: 'running',
  finishedAt: undefined,
  processed: 412,
  total: 864,
};

const FAILED_RUN: WatchImportRun = {
  ...DONE_RUN,
  state: 'failed',
  processed: 300,
  error: 'database disk image is malformed',
};

const READY_USERS: WatchImportUsersResponse = {
  available: true,
  source: READY_SOURCE,
  users: USERS,
  viewers: VIEWERS,
};

describe('admin-only access and navigation', () => {
  test('only an Admin can reach /settings/viewers and /settings/viewers/import', () => {
    const state = { adminExists: true, step: 'done' } as const;
    expect(routeFor(state, 'admin', WATCH_IMPORT_PATH, WATCH_IMPORT_PATH)).toBeUndefined();
    expect(routeFor(state, 'viewer', WATCH_IMPORT_PATH, WATCH_IMPORT_PATH)).toBe('/watch');
    expect(routeFor(state, 'viewer', '/settings/viewers', '/settings/viewers')).toBe('/watch');
    expect(routeFor(state, null, WATCH_IMPORT_PATH, WATCH_IMPORT_PATH)).toBe('/login');
  });

  test('the entry notice and Viewers card never render for a Viewer or unsigned caller', () => {
    const available: WatchImportStatusResponse = { available: true, dismissed: false, source: READY_SOURCE, run: null };
    expect(showWatchImportNotice(available, false, '/library', 'admin')).toBe(true);
    expect(showWatchImportNotice(available, false, '/library', 'viewer')).toBe(false);
    expect(showWatchImportNotice(available, false, '/library', null)).toBe(false);
    expect(watchImportCardState(available, 'admin')).not.toBeNull();
    expect(watchImportCardState(available, 'viewer')).toBeNull();
    expect(watchImportCardState(available, null)).toBeNull();
  });

  test('the sidebar keeps Viewers active on /settings/viewers/import', () => {
    expect(activeNav({ path: WATCH_IMPORT_PATH, query: {} })).toBe('viewers');
  });
});

describe('notice visibility', () => {
  test('shows on admin pages while available, hides when dismissed, unavailable, or already on the import page', () => {
    const available: WatchImportStatusResponse = { available: true, dismissed: false, source: READY_SOURCE, run: null };
    const noData: WatchImportStatusResponse = { available: false, dismissed: false, source: { status: 'noData' }, run: null };
    const dismissed: WatchImportStatusResponse = { available: false, dismissed: true, source: { status: 'noData' }, run: null };

    expect(showWatchImportNotice(available, false, '/library', 'admin')).toBe(true);
    expect(showWatchImportNotice(available, false, '/settings/viewers', 'admin')).toBe(true);
    expect(showWatchImportNotice(available, true, '/library', 'admin')).toBe(false);
    expect(showWatchImportNotice(available, false, WATCH_IMPORT_PATH, 'admin')).toBe(false);
    expect(showWatchImportNotice(noData, false, '/library', 'admin')).toBe(false);
    expect(showWatchImportNotice(dismissed, false, '/library', 'admin')).toBe(false);
    expect(showWatchImportNotice(undefined, false, '/library', 'admin')).toBe(false);
  });
});

describe('Settings → Viewers card state', () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime();

  test('no card when unavailable or dismissed', () => {
    expect(watchImportCardState({ available: false, dismissed: false, source: { status: 'noData' }, run: null }, 'admin', now)).toBeNull();
    expect(watchImportCardState({ available: false, dismissed: true, source: { status: 'noData' }, run: null }, 'admin', now)).toBeNull();
  });

  test('offer state before any run', () => {
    const card = watchImportCardState({ available: true, dismissed: false, source: READY_SOURCE, run: null }, 'admin', now);
    expect(card).toEqual({
      kind: 'offer',
      summary: "Jellyfin's data last written 2 Dec 2026 · 4 Jellyfin users",
    });
  });

  test('running state with live progress', () => {
    const card = watchImportCardState({ available: true, dismissed: false, source: READY_SOURCE, run: RUNNING_RUN }, 'admin', now);
    expect(card).toEqual({ kind: 'running', progressLine: 'Importing… 412 of 864' });
  });

  test('after-run state sums totals across Viewers', () => {
    const card = watchImportCardState({ available: true, dismissed: false, source: READY_SOURCE, run: DONE_RUN }, 'admin', now);
    expect(card).toEqual({
      kind: 'afterRun',
      summary: 'Last imported today at 14:02 · 27 resume points, 740 watched, 12 already in omnarr',
    });
  });

  test('unreadable state keeps the last run summary above the alert', () => {
    const card = watchImportCardState(
      {
        available: true,
        dismissed: false,
        source: { status: 'unreadable', reason: 'locked by another process', checkedAt: now },
        run: DONE_RUN,
      },
      'admin',
      now,
    );
    expect(card).toEqual({
      kind: 'unreadable',
      alertTitle: "Jellyfin's data couldn't be read: locked by another process.",
      lastRunLine: 'Last imported today at 14:02 · 27 resume points, 740 watched, 12 already in omnarr',
    });
  });
});

describe('import page state machine', () => {
  test.each([
    {
      name: 'status loading shows loading skeleton',
      input: { statusLoading: true, usersLoading: false, status: undefined, users: undefined, editingMapping: false },
      expected: { kind: 'loading', showIntro: true, header: { showRunAgain: false, showDoneMenu: false, showDisabledDone: false } },
    },
    {
      name: 'unknown source shows loading skeleton while inspect runs',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: false, dismissed: false, source: { status: 'unknown' as const }, run: null },
        users: undefined,
        editingMapping: false,
      },
      expected: { kind: 'loading', showIntro: true, header: { showRunAgain: false, showDoneMenu: false, showDisabledDone: false } },
    },
    {
      name: 'unknown source with inspect error surfaces unreadable with retry',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: false, dismissed: false, source: { status: 'unknown' as const }, run: null },
        users: undefined,
        editingMapping: false,
        inspectError: 'network down',
      },
      expected: {
        kind: 'unreadable',
        alertTitle: "Jellyfin's data couldn't be read: network down.",
        showIntro: true,
        header: { showRunAgain: false, showDoneMenu: true, showDisabledDone: false },
      },
    },
    {
      name: 'unknown source past timeout surfaces unreadable with retry',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: false, dismissed: false, source: { status: 'unknown' as const }, run: null },
        users: undefined,
        editingMapping: false,
        inspectTimedOut: true,
      },
      expected: {
        kind: 'unreadable',
        alertTitle: "Jellyfin's data couldn't be read: the worker did not answer in time.",
        showIntro: true,
        header: { showRunAgain: false, showDoneMenu: true, showDisabledDone: false },
      },
    },
    {
      name: 'noData source shows noData empty state',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: false, dismissed: false, source: { status: 'noData' as const }, run: null },
        users: undefined,
        editingMapping: false,
      },
      expected: { kind: 'noData', showIntro: false, header: { showRunAgain: false, showDoneMenu: false, showDisabledDone: false } },
    },
    {
      name: 'dismissed import shows noData empty state',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: false, dismissed: true, source: { status: 'noData' as const }, run: null },
        users: undefined,
        editingMapping: false,
      },
      expected: { kind: 'noData', showIntro: false, header: { showRunAgain: false, showDoneMenu: false, showDisabledDone: false } },
    },
    {
      name: 'unreadable source wins even when a prior run exists',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: true, dismissed: false, source: { status: 'unreadable' as const, reason: 'corrupt file.', checkedAt: 10 }, run: DONE_RUN },
        users: READY_USERS,
        editingMapping: false,
      },
      expected: {
        kind: 'unreadable',
        alertTitle: "Jellyfin's data couldn't be read: corrupt file.",
        showIntro: true,
        header: { showRunAgain: false, showDoneMenu: true, showDisabledDone: false },
      },
    },
    {
      name: 'every user empty shows nothing to import',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: true, dismissed: false, source: READY_SOURCE, run: null },
        users: { ...READY_USERS, users: [USERS[3]!] },
        editingMapping: false,
      },
      expected: { kind: 'nothing', showIntro: false, header: { showRunAgain: false, showDoneMenu: true, showDisabledDone: false } },
    },
    {
      name: 'ready source with no run shows mapping',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: true, dismissed: false, source: READY_SOURCE, run: null },
        users: READY_USERS,
        editingMapping: false,
      },
      expected: { kind: 'mapping', showIntro: true, header: { showRunAgain: false, showDoneMenu: true, showDisabledDone: false } },
    },
    {
      name: 'running import shows unified mapping view with run and disabled Done header',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: true, dismissed: false, source: READY_SOURCE, run: RUNNING_RUN },
        users: READY_USERS,
        editingMapping: true,
      },
      expected: { kind: 'mapping', run: RUNNING_RUN, showIntro: true, header: { showRunAgain: false, showDoneMenu: false, showDisabledDone: true } },
    },
    {
      name: 'completed run shows result with Run again and Done menu',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: true, dismissed: false, source: READY_SOURCE, run: DONE_RUN },
        users: READY_USERS,
        editingMapping: false,
      },
      expected: { kind: 'result', run: DONE_RUN, showIntro: false, header: { showRunAgain: true, showDoneMenu: true, showDisabledDone: false } },
    },
    {
      name: 'failed run shows result with Run again and Done menu',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: true, dismissed: false, source: READY_SOURCE, run: FAILED_RUN },
        users: READY_USERS,
        editingMapping: false,
      },
      expected: { kind: 'result', run: FAILED_RUN, showIntro: false, header: { showRunAgain: true, showDoneMenu: true, showDisabledDone: false } },
    },
    {
      name: 'already-run with editingMapping opens mapping',
      input: {
        statusLoading: false,
        usersLoading: false,
        status: { available: true, dismissed: false, source: READY_SOURCE, run: DONE_RUN },
        users: READY_USERS,
        editingMapping: true,
      },
      expected: { kind: 'mapping', showIntro: true, header: { showRunAgain: false, showDoneMenu: true, showDisabledDone: false } },
    },
  ])('$name', ({ input, expected }) => {
    expect(watchImportPageState(input)).toMatchObject(expected);
  });
});

describe('mapping helpers', () => {
  test('effectiveMapping keeps suggestions and forces empty users to null', () => {
    expect(effectiveMapping(USERS)).toEqual({
      'jf-1': 'v-admin',
      'jf-2': 'v-anna',
      'jf-3': null,
      'jf-4': null,
    });
  });

  test('picker groups and selected choice use discriminated kinds without colliding with viewer ids', () => {
    const groups = mappingPickerGroups(VIEWERS);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual([
      { kind: 'viewer', viewerId: 'v-admin', label: 'admin' },
      { kind: 'viewer', viewerId: 'v-anna', label: 'anna' },
      { kind: 'viewer', viewerId: 'v-ben', label: 'ben' },
    ]);
    expect(groups[1]?.map((item) => item.kind)).toEqual(['dontImport', 'newViewer']);
    expect(selectedPickerChoice('v-anna', VIEWERS)).toEqual({ kind: 'viewer', viewerId: 'v-anna', label: 'anna' });
    expect(selectedPickerChoice(null, VIEWERS)).toMatchObject({ kind: 'dontImport' });
    expect(selectedPickerChoice('deleted-viewer', VIEWERS)).toMatchObject({ kind: 'dontImport' });
  });

  test('mergedNotesByUser flags rows sharing a Viewer', () => {
    const mergedUsers = USERS.map((user) => (user.id === 'jf-3' ? { ...user, mappedViewerId: 'v-anna' } : user));
    expect(mergedNotesByUser(mergedUsers)).toEqual({
      'jf-2': 'Merged with Living room by the newer-wins rule',
      'jf-3': 'Merged with Anna by the newer-wins rule',
    });
  });

  test('mappingSummary aggregates mapped users and lists skipped users', () => {
    const mergedUsers = USERS.map((user) => (user.id === 'jf-3' ? { ...user, mappedViewerId: 'v-anna' } : user));
    expect(mappingSummary(mergedUsers, VIEWERS)).toEqual({
      receiving: [
        { viewerId: 'v-admin', username: 'admin', line: 'admin · 14 resume points · 312 watched' },
        { viewerId: 'v-anna', username: 'anna', line: 'anna · 7 resume points · 50 watched' },
      ],
      skipped: [],
      canImport: true,
    });

    const allSkipped = USERS.map((user) => ({ ...user, mappedViewerId: null }));
    const skippedSummary = mappingSummary(allSkipped, VIEWERS);
    expect(skippedSummary.canImport).toBe(false);
    expect(skippedSummary.skipped.map((entry) => entry.username)).toEqual(['Admin', 'Anna', 'Living room']);
  });

  test('formatUserCounts distinguishes zero-item users', () => {
    expect(formatUserCounts({ resumeCount: 0, watchedCount: 0 })).toBe('Nothing to import');
    expect(formatUserCounts({ resumeCount: 1, watchedCount: 4 })).toBe('1 resume point · 4 watched');
  });
});

describe('result helpers', () => {
  test('isSameMappingRerun detects a second run where everything was already in omnarr', () => {
    expect(isSameMappingRerun(DONE_RUN)).toBe(false);
    expect(
      isSameMappingRerun({
        state: 'done',
        viewers: [{ viewerId: 'v-anna', resumeImported: 0, watchedImported: 0, keptOmnarr: 12 }],
      }),
    ).toBe(true);
    expect(
      isSameMappingRerun({
        state: 'failed',
        viewers: [{ viewerId: 'v-anna', resumeImported: 0, watchedImported: 0, keptOmnarr: 12 }],
      }),
    ).toBe(false);
  });

  test('formatUnmatchedItem formats episodes and movies and groups by reason in hi-fi order', () => {
    const items = [
      {
        jellyfinUserId: 'jf-2',
        jellyfinUsername: 'Anna',
        viewerId: 'v-anna',
        title: 'Arrival',
        kind: 'movie' as const,
        reason: 'unidentified' as const,
      },
      {
        jellyfinUserId: 'jf-2',
        jellyfinUsername: 'Anna',
        viewerId: 'v-anna',
        title: 'Planet Earth II',
        kind: 'episode' as const,
        season: 1,
        episode: 2,
        reason: 'notInLibrary' as const,
      },
    ];
    const grouped = groupUnmatchedByReason(items);
    expect(grouped.map((g) => g.value)).toEqual(['notInLibrary', 'unidentified']);
    expect(grouped[0]).toMatchObject({
      label: "Not in omnarr's library",
      count: 1,
      lines: ['Planet Earth II · S01E02 · Anna'],
    });
    expect(grouped[1]).toMatchObject({
      count: 1,
      lines: ['Arrival · Anna'],
    });
  });

  test('formatting helpers handle dates, errors, and trailing periods', () => {
    const now = new Date(2026, 11, 8, 15, 0).getTime();
    expect(formatImportedAt(DONE_RUN, now)).toBe('Imported today at 14:02.');
    expect(formatImportedAt({ ...DONE_RUN, finishedAt: new Date(2026, 11, 7, 9, 5).getTime() }, now)).toBe('Imported yesterday at 09:05.');
    expect(stoppedTitle(undefined)).toBe('The import stopped: an unexpected error.');
    expect(startErrorText('noUsersMapped')).toBe('Pick a Viewer for at least one Jellyfin user.');
  });

  test('progressPercent returns null for non-positive total and a rounded 0..100 integer otherwise', async () => {
    expect(progressPercent(412, 864)).toBe(48);
    expect(progressPercent(900, 864)).toBe(100);
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: -10, max: 0 }), (processed, total) => {
        expect(progressPercent(processed, total)).toBeNull();
      }),
    );
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: 1, max: 10_000 }), (processed, total) => {
        const pct = progressPercent(processed, total);
        expect(pct).not.toBeNull();
        expect(Number.isInteger(pct)).toBe(true);
        expect(pct).toBeGreaterThanOrEqual(0);
        expect(pct).toBeLessThanOrEqual(100);
        if (processed >= total) {
          expect(pct).toBe(100);
        } else {
          expect(Math.abs(pct! - (processed / total) * 100)).toBeLessThanOrEqual(0.5);
        }
        if (processed === 0) expect(pct).toBe(0);
      }),
    );
  });
});

describe('session notice, inspector and volume cleanup', () => {
  test('Not now persists across tabs for the same session id, ignores unloaded session, and resets on next sign-in', () => {
    const data = new Map<string, string>();
    const sharedLocalStorage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
    };

    expect(hideNoticeForSession(sharedLocalStorage, undefined)).toBe(false);
    expect(data.size).toBe(0);
    expect(isNoticeHiddenForSession(sharedLocalStorage, undefined)).toBe(false);

    expect(hideNoticeForSession(sharedLocalStorage, 'sess-1')).toBe(true);
    expect(isNoticeHiddenForSession(sharedLocalStorage, 'sess-1')).toBe(true);
    expect(isNoticeHiddenForSession(sharedLocalStorage, 'sess-2')).toBe(false);
  });

  test('inspector requests inspect on page open and Run again, handles timeout and errors, and skips running/dismissed', async () => {
    vi.useFakeTimers();
    try {
      const ready: WatchImportStatusResponse = { available: true, dismissed: false, source: READY_SOURCE, run: null };
      const running: WatchImportStatusResponse = { available: true, dismissed: false, source: READY_SOURCE, run: RUNNING_RUN };
      const dismissed: WatchImportStatusResponse = { available: false, dismissed: true, source: { status: 'noData' }, run: null };
      const unknown: WatchImportStatusResponse = { available: false, dismissed: false, source: { status: 'unknown' }, run: null };

      const refresh = vi.fn<() => Promise<string | null>>(async () => null);
      const states: { inspectError: string | null; inspectTimedOut: boolean }[] = [];
      const pageInspector = createWatchImportInspector({
        refresh,
        onOpen: true,
        timeoutMs: 5_000,
        onChange: (state) => states.push(state),
      });

      pageInspector.onStatus(ready, 'admin');
      pageInspector.onStatus(ready, 'admin');
      expect(refresh).toHaveBeenCalledTimes(1);

      pageInspector.onRunAgain();
      expect(refresh).toHaveBeenCalledTimes(2);

      pageInspector.onStatus(running, 'admin');
      pageInspector.onRunAgain();
      expect(refresh).toHaveBeenCalledTimes(2);

      pageInspector.onStatus(dismissed, 'admin');
      pageInspector.onRunAgain();
      expect(refresh).toHaveBeenCalledTimes(2);
      pageInspector.dispose();

      const noticeRefresh = vi.fn<() => Promise<string | null>>(async () => null);
      const noticeInspector = createWatchImportInspector({
        refresh: noticeRefresh,
        onOpen: false,
        onChange: () => {},
      });
      noticeInspector.onStatus(ready, 'admin');
      expect(noticeRefresh).toHaveBeenCalledTimes(0);
      noticeInspector.onStatus(unknown, 'admin');
      expect(noticeRefresh).toHaveBeenCalledTimes(1);
      noticeInspector.dispose();

      const timeoutStates: { inspectError: string | null; inspectTimedOut: boolean }[] = [];
      const timeoutInspector = createWatchImportInspector({
        refresh: vi.fn(async () => null),
        onOpen: true,
        timeoutMs: 5_000,
        onChange: (state) => timeoutStates.push(state),
      });
      timeoutInspector.onStatus(unknown, 'admin');
      vi.advanceTimersByTime(5_000);
      expect(timeoutStates.at(-1)).toEqual({ inspectError: null, inspectTimedOut: true });
      timeoutInspector.onStatus(ready, 'admin');
      expect(timeoutStates.at(-1)).toEqual({ inspectError: null, inspectTimedOut: false });
      timeoutInspector.dispose();

      const errorStates: { inspectError: string | null; inspectTimedOut: boolean }[] = [];
      const errorInspector = createWatchImportInspector({
        refresh: vi.fn(async () => 'network offline'),
        onOpen: true,
        timeoutMs: 5_000,
        onChange: (state) => errorStates.push(state),
      });
      errorInspector.onStatus(unknown, 'admin');
      await Promise.resolve();
      expect(errorStates.at(-1)).toEqual({ inspectError: 'network offline', inspectTimedOut: false });
      errorInspector.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test('Done volume-removal command reads project name from docker compose config and still runs up -d when rm fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnarr-cmd-'));
    try {
      const logPath = join(dir, 'docker.log');
      const stubPath = join(dir, 'docker');
      writeFileSync(
        stubPath,
        [
          '#!/bin/sh',
          `printf '%s\\n' "$*" >> "${logPath}"`,
          'if [ "$1" = "compose" ] && [ "$2" = "config" ]; then',
          '  printf "name: customproj\\nservices: {}\\n"',
          '  exit 0',
          'fi',
          'if [ "$1" = "volume" ] && [ "$2" = "rm" ]; then',
          '  exit 1',
          'fi',
          'exit 0',
        ].join('\n'),
      );
      chmodSync(stubPath, 0o755);

      execFileSync('/bin/sh', ['-c', WATCH_IMPORT_DELETE_VOLUMES_CMD], {
        cwd: dir,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
      });

      const calls = readFileSync(logPath, 'utf8').trim().split('\n');
      expect(calls).toEqual(['compose down', 'compose config', 'volume rm -f customproj_jellyfin-config customproj_jellyfin-cache', 'compose up -d']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
