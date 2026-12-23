import type { PlayerUnitRow } from '@omnarr/contracts';

import type { OfflineDownload } from './offline/downloads';
import type { OfflineTitle, UnitId } from './offline/record';
import { type DownloadView, LEAVE_WORDS, listState, type RowLine, STARTING } from './offlineLooks';
import { isRunning } from './offlineProgress';
import { episodeCode, isMovie, progressOf, timeLeft } from './player';
import { titlePath } from './viewerRoutes';
import { isPlayable } from './viewerStates';

export type OfflineGroup = { title: 'Downloading' | 'Finished'; downloads: readonly OfflineDownload[] };

export const isInFinished = ({ status }: OfflineDownload): boolean => status.name === 'finished' || status.name === 'cleared';

export function offlineGroups(downloads: readonly OfflineDownload[]): OfflineGroup[] {
  const underWay = downloads.filter((download) => !isInFinished(download));
  const finished = downloads.filter(isInFinished).sort((a, b) => b.finishedAt - a.finishedAt);
  const groups: OfflineGroup[] = [
    { title: 'Downloading', downloads: [...underWay.filter(isRunning), ...underWay.filter((download) => !isRunning(download))] },
    { title: 'Finished', downloads: finished },
  ];
  return groups.filter((group) => group.downloads.length > 0);
}

export function newlyFinished(now: readonly OfflineDownload[], before: readonly OfflineDownload[]): OfflineDownload | undefined {
  const underWay = new Set(before.filter((download) => !isInFinished(download)).map(({ title }) => title.unitId));
  return now.find(({ status, title }) => status.name === 'finished' && underWay.has(title.unitId));
}

export const entryInPlaceOf = (unitId: UnitId, before: readonly UnitId[], now: readonly UnitId[]): UnitId | undefined =>
  before.slice(before.indexOf(unitId)).find((shown) => now.includes(shown)) ?? now.at(-1);

export type EntryNames = { title: string; detail: string; spoken: string };

export function entryNames(unit: OfflineTitle): EntryNames {
  const { title, kind, year } = unit.work;
  if (isMovie(kind)) return { title, detail: year?.toString() ?? '', spoken: title };
  const code = episodeCode(unit);
  return { title, detail: unit.title ? `${code} · ${unit.title}` : code, spoken: `${title}, ${code}` };
}

export type EntryButton = { does: 'downloadAgain' | 'retry' | 'leave'; label: string };

function buttonsOf({ state, failed, canRetry, leaving }: DownloadView): EntryButton[] {
  if (!failed) return [];
  const leave: EntryButton = { does: 'leave', label: LEAVE_WORDS[leaving] };
  if (state === 'cleared') return [{ does: 'downloadAgain', label: 'Download again' }, leave];
  return canRetry ? [{ does: 'retry', label: 'Try again' }, leave] : [leave];
}

export type EntryLook = {
  playsFrom: 'entry' | 'picture' | 'nowhere';
  state?: RowLine;
  facts?: string;
  progress: number | null;
  isWatched: boolean;
  isGrey: boolean;
  buttons: EntryButton[];
};

export function entryLook(view: DownloadView, unit: PlayerUnitRow | null | undefined, isStartingToPlay: boolean): EntryLook {
  const { state, listLine, failed, canRetry } = view;
  const look = {
    state: isStartingToPlay ? STARTING : listState(view),
    isGrey: failed && !canRetry,
    buttons: buttonsOf(view),
    progress: null,
    isWatched: false,
  };
  if (state === 'cleared') return { ...look, playsFrom: 'picture' };
  if (state !== 'finished') return { ...look, playsFrom: 'nowhere', facts: listLine };
  const left = unit ? timeLeft(unit.watch, unit.durationSeconds) : undefined;
  return {
    ...look,
    playsFrom: 'entry',
    state: isStartingToPlay ? STARTING : undefined,
    facts: left ? `${listLine} · ${left}` : listLine,
    progress: unit ? progressOf(unit.watch, unit.durationSeconds) : null,
    isWatched: unit?.watch.watched ?? false,
  };
}

export type EntryMenuItem = { label: string; icon: string; to?: string; onSelect?: () => unknown };

function goToItem({ unitId, work }: OfflineTitle): EntryMenuItem {
  const page = titlePath(work.workId);
  return isMovie(work.kind)
    ? { label: 'Go to movie', icon: 'i-lucide-film', to: page }
    : { label: 'Go to episode', icon: 'i-lucide-tv', to: `${page}/${unitId}` };
}

export function entryMenu(
  title: OfflineTitle,
  unit: PlayerUnitRow | null | undefined,
  watchedItem: (unit: PlayerUnitRow) => EntryMenuItem,
  remove: () => unknown,
): EntryMenuItem[][] {
  const removeItem = { label: 'Remove from this phone', icon: 'i-lucide-trash-2', onSelect: remove };
  if (!unit) return [[removeItem]];
  return [[goToItem(title), ...(isPlayable(unit.state) ? [watchedItem(unit)] : [])], [removeItem]];
}
