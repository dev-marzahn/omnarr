import { computed, reactive, type Ref } from 'vue';

import type { OfflineDownload, OfflineDownloads, OfflineRefusal, UndoStart } from './offline/downloads';
import type { OfflineTitle, UnitId } from './offline/record';
import type { OfflineSupport } from './offline/support';
import { pause } from './offline/timing';
import { HOME_SCREEN, leaveDialog, noSpaceDialog, type OfflineDialog, type StartFailure, UNSUPPORTED } from './offlineDialogs';
import { oncePerViewer } from './offlineOnce';
import { isUnfinished, withNextInLineRunning } from './offlineProgress';
import { reached } from './reached';

export type OfflineEngine = Pick<OfflineDownloads, 'downloads' | 'usage' | 'offer' | 'start' | 'retry' | 'remove'> & {
  support: Readonly<Ref<OfflineSupport | undefined>>;
};

type CloseHint = () => void;

export type OfflineScreen = {
  viewerId: () => string | undefined;
  ask: (dialog: OfflineDialog) => Promise<boolean>;
  isPlayerOpen: () => boolean;
  sayKeepOpen: () => CloseHint;
  sayNotStarted: (failure: StartFailure) => void;
  isIphoneTab: () => boolean;
  showsList: () => boolean;
  openList: () => Promise<unknown>;
};

export type OfflineActions = {
  isStarting: (unitId: UnitId) => boolean;
  download: (title: OfflineTitle) => Promise<void>;
  tryAgain: (unitId: UnitId) => Promise<void>;
  leave: (unitId: UnitId) => Promise<void>;
};

type Turn = 'checkingSpace' | 'refusedForSpace' | 'underWay' | 'removed';
type Refused = { refused: OfflineRefusal | 'failed'; needsBytes?: number };
type TapOutcome = 'started' | 'dropped' | Refused;

const SPACE_CHECKED_WITHIN_MS = 20_000;

function turnOf(download: OfflineDownload | undefined): Turn {
  if (!download) return 'removed';
  const { status, storedBytes } = download;
  if (status.name === 'stopped' && status.reason === 'noSpaceToStart') return 'refusedForSpace';
  return status.name === 'downloading' && storedBytes === 0 ? 'checkingSpace' : 'underWay';
}

export function offlineActions(offline: OfflineEngine, screen: OfflineScreen): OfflineActions {
  const starting = reactive(new Set<UnitId>());
  const keepOpenHint = oncePerViewer('keepOpenHint');
  const downloadsInTab = oncePerViewer('downloadsInTab');

  const downloadOf = (unitId: UnitId) => withNextInLineRunning(offline.downloads.value).find(({ title }) => title.unitId === unitId);

  async function agreesToTab(viewerId: string): Promise<boolean> {
    if (!screen.isIphoneTab() || downloadsInTab.isDone(viewerId)) return true;
    if (!(await screen.ask(HOME_SCREEN))) return false;
    downloadsInTab.markDone(viewerId);
    return true;
  }

  async function turnAfterSpaceCheck(unitId: UnitId): Promise<Turn> {
    const download = computed(() => downloadOf(unitId));
    const turn = computed(() => turnOf(download.value));
    const checking = new AbortController();
    const checked = async () => {
      await reached(download, (current): current is OfflineDownload => current !== undefined && isUnfinished(current), checking.signal);
      await reached(turn, (now): now is Exclude<Turn, 'checkingSpace'> => now !== 'checkingSpace', checking.signal);
    };
    await Promise.race([checked(), pause(SPACE_CHECKED_WITHIN_MS, checking.signal)]);
    checking.abort();
    return turn.value;
  }

  async function undoRefused(unitId: UnitId, undo: UndoStart): Promise<Refused> {
    const turn = computed(() => turnOf(downloadOf(unitId)));
    const needsBytes = downloadOf(unitId)?.totalBytes;
    await undo();
    await reached(turn, (now): now is Exclude<Turn, 'refusedForSpace'> => now !== 'refusedForSpace');
    return { refused: 'noSpace', needsBytes };
  }

  async function refusedAtStart(refused: OfflineRefusal, unitId: UnitId): Promise<Refused> {
    if (refused !== 'noSpace') return { refused };
    const answer = await offline.offer(unitId);
    return { refused, needsBytes: 'offer' in answer ? answer.offer.sizeBytes : undefined };
  }

  async function outcomeOfTap(title: OfflineTitle, viewerId: string): Promise<TapOutcome> {
    const { unitId } = title;
    const support = await reached(offline.support, (known) => known !== undefined);
    if (support !== 'supported') return { refused: support };
    if (!(await agreesToTab(viewerId))) return 'dropped';
    const result = await offline.start(title);
    if ('refused' in result) return refusedAtStart(result.refused, unitId);
    const turn = await turnAfterSpaceCheck(unitId);
    if (turn === 'refusedForSpace') return undoRefused(unitId, result.undo);
    return turn === 'underWay' ? 'started' : 'dropped';
  }

  async function whileStarting(unitId: UnitId, tap: () => Promise<TapOutcome>): Promise<TapOutcome> {
    starting.add(unitId);
    try {
      return await tap();
    } catch {
      return { refused: 'failed' };
    } finally {
      starting.delete(unitId);
    }
  }

  async function sayNoSpace(needsBytes: number | undefined): Promise<void> {
    if (await screen.ask(noSpaceDialog(needsBytes, offline.usage.value, screen.showsList()))) await screen.openList();
  }

  async function sayRefused({ refused, needsBytes }: Refused): Promise<void> {
    switch (refused) {
      case 'needsHttps':
      case 'noStorage':
        await screen.ask(UNSUPPORTED[refused]);
        return;
      case 'noSpace':
        return sayNoSpace(needsBytes);
      default:
        screen.sayNotStarted(refused);
    }
  }

  async function hintToKeepOpen(viewerId: string): Promise<void> {
    const hintApplies = computed(() => !screen.isPlayerOpen() && offline.downloads.value.some(isUnfinished));
    if (keepOpenHint.isDone(viewerId) || !hintApplies.value) return;
    keepOpenHint.markDone(viewerId);
    const closeHint = screen.sayKeepOpen();
    await reached(hintApplies, (applies): applies is false => !applies);
    closeHint();
  }

  return {
    isStarting: (unitId) => starting.has(unitId),
    async download(title) {
      const { unitId } = title;
      const viewerId = screen.viewerId();
      if (viewerId === undefined || starting.has(unitId)) return;
      const outcome = await whileStarting(unitId, () => outcomeOfTap(title, viewerId));
      if (outcome === 'started') void hintToKeepOpen(viewerId);
      else if (outcome !== 'dropped') await sayRefused(outcome);
    },
    async tryAgain(unitId) {
      await offline.retry(unitId);
      if ((await turnAfterSpaceCheck(unitId)) === 'refusedForSpace') await sayNoSpace(downloadOf(unitId)?.totalBytes);
    },
    async leave(unitId) {
      const download = downloadOf(unitId);
      const dialog = download && leaveDialog(download);
      if (!dialog || (await screen.ask(dialog))) await offline.remove(unitId);
    },
  };
}
