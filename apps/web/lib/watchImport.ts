import type {
  JellyfinUserSummary,
  Role,
  ViewerDto,
  WatchImportMapping,
  WatchImportRun,
  WatchImportStartError,
  WatchImportStatusResponse,
  WatchImportUnmatchedItem,
  WatchImportUnmatchedReason,
  WatchImportUserRow,
  WatchImportUsersResponse,
} from '@omnarr/contracts';

export const VIEWERS_PATH = '/settings/viewers';
export const WATCH_IMPORT_PATH = '/settings/viewers/import';
export const WATCH_IMPORT_MAPPING_PATH = `${WATCH_IMPORT_PATH}?step=mapping`;
export const WATCH_IMPORT_NOTICE_STORAGE_KEY = 'omnarr:watch-import-notice-hidden';
export const WATCH_IMPORT_INSPECT_TIMEOUT_MS = 15_000;
export const WATCH_IMPORT_DELETE_VOLUMES_CMD =
  'docker compose down; p=$(docker compose config | sed -n "s|^name: ||p"); docker volume rm -f "${p}_jellyfin-config" "${p}_jellyfin-cache"; docker compose up -d';

export const WATCH_IMPORT_COPY = {
  notice: {
    title: 'Jellyfin is no longer part of omnarr.',
    description: "Bring your household's resume points and watched marks over.",
    action: 'Import watch state',
    dismiss: 'Not now',
  },
  card: {
    title: 'Watch state from Jellyfin',
    description: "Jellyfin was omnarr's media server before the Player. Its resume points and watched marks can come over once; Jellyfin itself is gone.",
    start: 'Start',
    runAgain: 'Run again',
    tryAgain: 'Try again',
    done: 'Done with Jellyfin',
    waitForFinish: 'Wait for the import to finish.',
  },
  mapping: {
    title: 'Watch state from Jellyfin',
    intro:
      "Pick the Viewer each Jellyfin user's resume points and watched marks go to. Matching names are suggested. Where both sides have the same episode or movie, the newer one wins.",
    suggested: 'Suggested',
    dontImport: "Don't import",
    newViewer: 'New viewer…',
    nothingToImport: 'Nothing to import',
    summaryTitle: 'This run brings',
    summaryDescription: 'What each Viewer gets. Newer progress in omnarr stays.',
    notImported: 'Not imported',
    noUndo: "Imported marks can't be removed in one go.",
    pickAtLeastOne: 'Pick a Viewer for at least one Jellyfin user.',
    importAction: 'Import',
  },
  running: {
    title: 'Importing…',
    description: "You can leave this page: the import goes on, and each Viewer sees their resume points and marks appear as they're written.",
  },
  result: {
    importedPrefix: 'Imported',
    resumeLabel: 'resume points',
    watchedLabel: 'watched',
    keptLabel: 'already in omnarr, kept',
    sameMappingNote: "'Already in omnarr, kept' counts what is as new in omnarr as in Jellyfin, so a run with the same mapping keeps everything.",
    unmatchedTitle: 'Not brought over',
    unmatchedDescription: "Items the import couldn't match to anything in omnarr, by why.",
    stoppedDescription: 'What it brought over before it stopped stays. Run again picks up the rest.',
    deletedViewer: 'Deleted viewer',
  },
  nothing: {
    title: 'Nothing to bring over',
    description: "Jellyfin's users have no resume points or watched marks. You can be done with Jellyfin.",
  },
  noData: {
    title: 'No Jellyfin data to import',
    description: "There is no kept Jellyfin data on this install, or you've already finished with Jellyfin.",
    back: 'Back to Viewers',
  },
  done: {
    title: 'Done with Jellyfin?',
    description: "omnarr forgets Jellyfin. You can then delete Jellyfin's data from disk; omnarr won't need it again.",
    commandIntro: "To delete it, run this where omnarr's compose file is:",
    permanent: 'The import and this page go for good.',
    confirm: 'Done with Jellyfin',
    toast: 'Done with Jellyfin',
  },
  startErrors: {
    noUsersMapped: 'Pick a Viewer for at least one Jellyfin user.',
    alreadyRunning: 'An import is already running.',
    sourceUnavailable: "Jellyfin's data isn't available right now.",
    dismissed: 'The import has already been finished.',
  } satisfies Record<WatchImportStartError, string>,
  errors: {
    loadFailed: "Couldn't load the watch-state import.",
    saveFailed: "Couldn't save the mapping. Try again.",
    startFailed: "Couldn't start the import. Try again.",
    refreshFailed: "Couldn't check Jellyfin's data. Try again.",
    dismissFailed: "Couldn't finish with Jellyfin. Try again.",
  },
  reasons: {
    inspectTimeout: 'the worker did not answer in time',
    unexpectedStop: 'an unexpected error',
  },
} as const;

export const UNMATCHED_REASON_ORDER: readonly WatchImportUnmatchedReason[] = ['notInLibrary', 'titleDeleted', 'episodeNotInOmnarr', 'noFile', 'unidentified'];

export const UNMATCHED_REASON_META: Record<WatchImportUnmatchedReason, { label: string; hint: string }> = {
  notInLibrary: {
    label: "Not in omnarr's library",
    hint: 'Import the file from Scan, then run the import again.',
  },
  titleDeleted: {
    label: 'Its title was deleted from omnarr',
    hint: 'Add the title again, then run the import again.',
  },
  episodeNotInOmnarr: {
    label: "The episode isn't in omnarr",
    hint: "TMDB doesn't list this episode or special.",
  },
  noFile: {
    label: 'No file in omnarr now',
    hint: 'Once the file is back, run the import again.',
  },
  unidentified: {
    label: "Jellyfin didn't identify it",
    hint: 'Jellyfin had no ids for it, and its file has moved.',
  },
};

export type NoticeStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function readHiddenNoticeSession(storage: NoticeStorage | null): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(WATCH_IMPORT_NOTICE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function isNoticeHiddenForSession(storage: NoticeStorage | null, sessionId: string | undefined): boolean {
  if (!sessionId) return false;
  return readHiddenNoticeSession(storage) === sessionId;
}

export function hideNoticeForSession(storage: NoticeStorage | null, sessionId: string | undefined): boolean {
  if (!storage || !sessionId) return false;
  try {
    storage.setItem(WATCH_IMPORT_NOTICE_STORAGE_KEY, sessionId);
    return true;
  } catch {
    return false;
  }
}

export const shouldRequestInspect = (dismissed: boolean, runState: WatchImportRun['state'] | undefined): boolean => !dismissed && runState !== 'running';

export type WatchImportInspectState = {
  inspectError: string | null;
  inspectTimedOut: boolean;
};

export function createWatchImportInspector(options: {
  refresh: (opts?: { silent?: boolean }) => Promise<string | null>;
  onChange: (state: WatchImportInspectState) => void;
  onOpen: boolean;
  timeoutMs?: number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}) {
  const timeoutMs = options.timeoutMs ?? WATCH_IMPORT_INSPECT_TIMEOUT_MS;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;

  let inspectError: string | null = null;
  let inspectTimedOut = false;
  let initialSent = false;
  let currentStatus: WatchImportStatusResponse | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function emit() {
    options.onChange({ inspectError, inspectTimedOut });
  }

  function clearPendingTimer() {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  }

  function armTimer() {
    clearPendingTimer();
    inspectTimedOut = false;
    if (currentStatus?.source.status !== 'unknown') return;
    timer = setTimer(() => {
      if (currentStatus?.source.status === 'unknown') {
        inspectTimedOut = true;
        emit();
      }
    }, timeoutMs);
  }

  async function trigger(triggerOptions?: { silent?: boolean }) {
    inspectError = null;
    armTimer();
    emit();
    const failure = await options.refresh(triggerOptions);
    if (failure) {
      clearPendingTimer();
      inspectError = failure;
      emit();
    }
  }

  function onStatus(status: WatchImportStatusResponse | undefined, role: Role | null = 'admin') {
    currentStatus = status;
    if (!status || role !== 'admin') return;
    if (status.source.status !== 'unknown') {
      clearPendingTimer();
      if (inspectError !== null || inspectTimedOut) {
        inspectError = null;
        inspectTimedOut = false;
        emit();
      }
    }
    if (initialSent || !shouldRequestInspect(status.dismissed, status.run?.state)) return;
    if (!options.onOpen && status.source.status !== 'unknown') return;
    initialSent = true;
    void trigger({ silent: true });
  }

  function onRunAgain() {
    if (!currentStatus || !shouldRequestInspect(currentStatus.dismissed, currentStatus.run?.state)) return;
    void trigger({ silent: true });
  }

  function retry() {
    return trigger();
  }

  function dispose() {
    clearPendingTimer();
  }

  return { onStatus, onRunAgain, retry, dispose };
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

const plural = (count: number, singular: string, pluralWord: string) => `${count} ${count === 1 ? singular : pluralWord}`;

const stripTrailingPeriod = (text: string) => text.trim().replace(/\.+$/, '');

export const formatJellyfinDate = (timestamp: number): string => DATE_FORMAT.format(new Date(timestamp));

export function formatImportWhen(timestamp: number, now: number = Date.now()): string {
  const date = new Date(timestamp);
  const current = new Date(now);
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(current) - startOfDay(date)) / 86_400_000);
  const timeText = TIME_FORMAT.format(date);
  if (dayDiff === 0) return `today at ${timeText}`;
  if (dayDiff === 1) return `yesterday at ${timeText}`;
  return `${DATE_FORMAT.format(date)} at ${timeText}`;
}

export const formatImportedAt = (run: Pick<WatchImportRun, 'startedAt' | 'finishedAt'>, now?: number): string =>
  `${WATCH_IMPORT_COPY.result.importedPrefix} ${formatImportWhen(run.finishedAt ?? run.startedAt, now)}.`;

export const formatProgress = (processed: number, total: number): string => (total > 0 ? `${processed} of ${total}` : '');

export const progressPercent = (processed: number, total: number): number | null => (total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : null);

export const userHasItems = (user: Pick<JellyfinUserSummary, 'resumeCount' | 'watchedCount'>): boolean => user.resumeCount > 0 || user.watchedCount > 0;

export function formatUserCounts(user: Pick<JellyfinUserSummary, 'resumeCount' | 'watchedCount'>): string {
  if (!userHasItems(user)) return WATCH_IMPORT_COPY.mapping.nothingToImport;
  return `${plural(user.resumeCount, 'resume point', 'resume points')} · ${user.watchedCount} watched`;
}

export function runTotals(run: Pick<WatchImportRun, 'viewers'>): { resume: number; watched: number; kept: number } {
  return run.viewers.reduce(
    (acc, viewer) => ({
      resume: acc.resume + viewer.resumeImported,
      watched: acc.watched + viewer.watchedImported,
      kept: acc.kept + viewer.keptOmnarr,
    }),
    { resume: 0, watched: 0, kept: 0 },
  );
}

export function lastImportedLine(run: Pick<WatchImportRun, 'startedAt' | 'finishedAt' | 'viewers'>, now?: number): string {
  const totals = runTotals(run);
  const when = formatImportWhen(run.finishedAt ?? run.startedAt, now);
  return `Last imported ${when} · ${plural(totals.resume, 'resume point', 'resume points')}, ${totals.watched} watched, ${totals.kept} already in omnarr`;
}

export const unreadableTitle = (reason: string): string => `Jellyfin's data couldn't be read: ${stripTrailingPeriod(reason)}.`;

export const stoppedTitle = (reason: string | undefined): string =>
  `The import stopped: ${stripTrailingPeriod(reason || WATCH_IMPORT_COPY.reasons.unexpectedStop)}.`;

export function showWatchImportNotice(
  status: WatchImportStatusResponse | undefined,
  hiddenForSession: boolean,
  path: string,
  role: Role | null = 'admin',
): boolean {
  if (role !== 'admin' || !status?.available || hiddenForSession) return false;
  return path !== WATCH_IMPORT_PATH;
}

export type WatchImportCardView =
  | { kind: 'running'; progressLine: string }
  | { kind: 'unreadable'; alertTitle: string; lastRunLine?: string }
  | { kind: 'afterRun'; summary: string }
  | { kind: 'offer'; summary: string };

export function watchImportCardState(status: WatchImportStatusResponse | undefined, role: Role | null = 'admin', now?: number): WatchImportCardView | null {
  if (role !== 'admin' || !status?.available) return null;
  if (status.run?.state === 'running') {
    const progress = formatProgress(status.run.processed, status.run.total);
    return { kind: 'running', progressLine: progress ? `Importing… ${progress}` : 'Importing…' };
  }
  if (status.source.status === 'unreadable') {
    return {
      kind: 'unreadable',
      alertTitle: unreadableTitle(status.source.reason),
      ...(status.run ? { lastRunLine: lastImportedLine(status.run, now) } : {}),
    };
  }
  if (status.source.status !== 'ready') return null;
  if (status.run) {
    return { kind: 'afterRun', summary: lastImportedLine(status.run, now) };
  }
  return {
    kind: 'offer',
    summary: `Jellyfin's data last written ${formatJellyfinDate(status.source.lastModifiedAt)} · ${plural(status.source.users.length, 'Jellyfin user', 'Jellyfin users')}`,
  };
}

export type WatchImportHeaderState = {
  showRunAgain: boolean;
  showDoneMenu: boolean;
  showDisabledDone: boolean;
};

type PageChrome = {
  showIntro: boolean;
  header: WatchImportHeaderState;
};

type PageBodyState =
  | { kind: 'loading' }
  | { kind: 'noData' }
  | { kind: 'unreadable'; alertTitle: string }
  | { kind: 'result'; run: WatchImportRun; viewers: ViewerDto[] }
  | { kind: 'nothing' }
  | { kind: 'mapping'; users: WatchImportUserRow[]; viewers: ViewerDto[]; run?: WatchImportRun };

export type WatchImportPageView = PageChrome & PageBodyState;

function pageChrome(body: PageBodyState): PageChrome {
  const isRunning = body.kind === 'mapping' && body.run !== undefined;
  return {
    showIntro: body.kind === 'loading' || body.kind === 'unreadable' || body.kind === 'mapping',
    header: {
      showRunAgain: body.kind === 'result',
      showDoneMenu: body.kind === 'unreadable' || body.kind === 'nothing' || body.kind === 'result' || (body.kind === 'mapping' && !isRunning),
      showDisabledDone: isRunning,
    },
  };
}

function resolvePageBody(input: {
  statusLoading: boolean;
  usersLoading: boolean;
  status: WatchImportStatusResponse | undefined;
  users: WatchImportUsersResponse | undefined;
  editingMapping: boolean;
  inspectError?: string | null;
  inspectTimedOut?: boolean;
}): PageBodyState {
  if (input.statusLoading || !input.status) return { kind: 'loading' };
  if (input.status.dismissed || input.status.source.status === 'noData') return { kind: 'noData' };
  if (input.status.source.status === 'unknown') {
    if (input.inspectError || input.inspectTimedOut) {
      return { kind: 'unreadable', alertTitle: unreadableTitle(input.inspectError || WATCH_IMPORT_COPY.reasons.inspectTimeout) };
    }
    return { kind: 'loading' };
  }
  if (input.status.source.status === 'unreadable') {
    return { kind: 'unreadable', alertTitle: unreadableTitle(input.status.source.reason) };
  }
  if (input.usersLoading || !input.users) return { kind: 'loading' };
  if (input.status.run?.state === 'running') {
    return { kind: 'mapping', users: input.users.users, viewers: input.users.viewers, run: input.status.run };
  }
  if (input.status.run && !input.editingMapping) {
    return { kind: 'result', run: input.status.run, viewers: input.users.viewers };
  }
  if (!input.users.users.some(userHasItems)) return { kind: 'nothing' };
  return { kind: 'mapping', users: input.users.users, viewers: input.users.viewers };
}

export function watchImportPageState(input: Parameters<typeof resolvePageBody>[0]): WatchImportPageView {
  const body = resolvePageBody(input);
  return { ...body, ...pageChrome(body) };
}

export type MappingPickerChoice =
  | { kind: 'viewer'; viewerId: string; label: string }
  | { kind: 'dontImport'; label: string }
  | { kind: 'newViewer'; label: string; icon: string };

const DONT_IMPORT_CHOICE: MappingPickerChoice = { kind: 'dontImport', label: WATCH_IMPORT_COPY.mapping.dontImport };
const NEW_VIEWER_CHOICE: MappingPickerChoice = { kind: 'newViewer', label: WATCH_IMPORT_COPY.mapping.newViewer, icon: 'i-lucide-user-plus' };

export function mappingPickerGroups(viewers: readonly ViewerDto[]): MappingPickerChoice[][] {
  return [viewers.map((viewer) => ({ kind: 'viewer', viewerId: viewer.id, label: viewer.username })), [DONT_IMPORT_CHOICE, NEW_VIEWER_CHOICE]];
}

export function selectedPickerChoice(mappedViewerId: string | null, viewers: readonly ViewerDto[]): MappingPickerChoice {
  if (!mappedViewerId) return DONT_IMPORT_CHOICE;
  const viewer = viewers.find((entry) => entry.id === mappedViewerId);
  return viewer ? { kind: 'viewer', viewerId: viewer.id, label: viewer.username } : DONT_IMPORT_CHOICE;
}

export function effectiveMapping(users: readonly WatchImportUserRow[]): WatchImportMapping {
  const mapping: WatchImportMapping = {};
  for (const user of users) {
    mapping[user.id] = userHasItems(user) ? user.mappedViewerId : null;
  }
  return mapping;
}

const listNames = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

export function mergedNotesByUser(users: readonly WatchImportUserRow[]): Record<string, string> {
  const byViewer = new Map<string, WatchImportUserRow[]>();
  for (const user of users) {
    if (!userHasItems(user) || !user.mappedViewerId) continue;
    const list = byViewer.get(user.mappedViewerId) ?? [];
    list.push(user);
    byViewer.set(user.mappedViewerId, list);
  }
  const notes: Record<string, string> = {};
  for (const group of byViewer.values()) {
    if (group.length < 2) continue;
    for (const user of group) {
      const others = group.filter((other) => other.id !== user.id).map((other) => other.username);
      notes[user.id] = `Merged with ${listNames(others)} by the newer-wins rule`;
    }
  }
  return notes;
}

export type MappingSummary = {
  receiving: { viewerId: string; username: string; line: string }[];
  skipped: { userId: string; username: string }[];
  canImport: boolean;
};

export function mappingSummary(users: readonly WatchImportUserRow[], viewers: readonly ViewerDto[]): MappingSummary {
  const totalsByViewer = new Map<string, { resume: number; watched: number }>();
  const skipped: { userId: string; username: string }[] = [];

  for (const user of users) {
    if (!userHasItems(user)) continue;
    if (!user.mappedViewerId) {
      skipped.push({ userId: user.id, username: user.username });
      continue;
    }
    const existing = totalsByViewer.get(user.mappedViewerId) ?? { resume: 0, watched: 0 };
    existing.resume += user.resumeCount;
    existing.watched += user.watchedCount;
    totalsByViewer.set(user.mappedViewerId, existing);
  }

  const receiving = viewers.flatMap((viewer) => {
    const totals = totalsByViewer.get(viewer.id);
    if (!totals) return [];
    return [
      {
        viewerId: viewer.id,
        username: viewer.username,
        line: `${viewer.username} · ${plural(totals.resume, 'resume point', 'resume points')} · ${totals.watched} watched`,
      },
    ];
  });

  return { receiving, skipped, canImport: receiving.length > 0 };
}

export const startErrorText = (error: WatchImportStartError): string => WATCH_IMPORT_COPY.startErrors[error];

export function isSameMappingRerun(run: Pick<WatchImportRun, 'state' | 'viewers'>): boolean {
  if (run.state !== 'done' || run.viewers.length === 0) return false;
  const totals = runTotals(run);
  return totals.resume === 0 && totals.watched === 0 && totals.kept > 0;
}

const padEpisode = (n: number) => String(n).padStart(2, '0');

export function formatUnmatchedItem(item: WatchImportUnmatchedItem): string {
  const episodeCode =
    item.kind === 'episode' && item.season !== undefined && item.episode !== undefined ? `S${padEpisode(item.season)}E${padEpisode(item.episode)}` : undefined;
  return [item.title, ...(episodeCode ? [episodeCode] : []), item.jellyfinUsername].join(' · ');
}

export type UnmatchedReasonGroup = {
  value: WatchImportUnmatchedReason;
  label: string;
  hint: string;
  count: number;
  lines: string[];
};

export function groupUnmatchedByReason(items: readonly WatchImportUnmatchedItem[]): UnmatchedReasonGroup[] {
  const byReason = new Map<WatchImportUnmatchedReason, string[]>();
  for (const item of items) {
    const lines = byReason.get(item.reason) ?? [];
    lines.push(formatUnmatchedItem(item));
    byReason.set(item.reason, lines);
  }
  return UNMATCHED_REASON_ORDER.flatMap((reason) => {
    const lines = byReason.get(reason);
    if (!lines || lines.length === 0) return [];
    const meta = UNMATCHED_REASON_META[reason];
    return [{ value: reason, label: meta.label, hint: meta.hint, count: lines.length, lines }];
  });
}
