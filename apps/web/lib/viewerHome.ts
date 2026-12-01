import type { PlayerHome, PlayerUnitCard, PlayerUnitRow } from '@omnarr/contracts';

import { episodeCode, playPath } from './player';
import { titlePath } from './viewerRoutes';
import { isPlayable } from './viewerStates';

export function unitLine(unit: Pick<PlayerUnitRow, 'season' | 'episode' | 'title'>): string {
  return [episodeCode(unit), unit.title].filter((part) => part !== undefined).join(' · ');
}

export function stillCardText(card: PlayerUnitCard): { title: string; line?: string } {
  if (card.work.kind === 'movie') return { title: card.work.title, ...(card.work.year === undefined ? {} : { line: String(card.work.year) }) };
  return { title: card.work.title, line: unitLine(card) };
}

export function stillCardTarget(card: PlayerUnitCard): string {
  if (isPlayable(card.state)) return playPath(card.unitId, card.watch.resumeSeconds ?? 0);
  return card.work.kind === 'movie' ? titlePath(card.work.workId) : titlePath(card.work.workId, card.unitId);
}

export const isHomeEmpty = (home: PlayerHome): boolean =>
  home.continueWatching.length + home.nextUp.length + home.recentlyAdded.length === 0 && home.libraries.every((row) => row.works.length === 0);

export const shownLibraries = (home: PlayerHome): PlayerHome['libraries'] => home.libraries.filter((row) => row.works.length > 0);

export const recentLine = ({ work, newest }: PlayerHome['recentlyAdded'][number]): string | undefined =>
  work.kind === 'series' ? episodeCode(newest) : work.year?.toString();
