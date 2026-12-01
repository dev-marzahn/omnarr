import type { PlayableSources, PlayerWorkState, PlaySourceFormat, WorkKind } from '@omnarr/contracts';

import { isMovie } from './player';
import { preparingHere } from './playerFormats';
import { type CalendarDate, dayWords } from './viewerDates';

export type TitleBlock = { name: 'play' } | { name: 'preparingHere' } | { name: 'state'; state: PlayerWorkState };

export function titleBlock(state: PlayerWorkState, sources: PlayableSources | undefined, decodable: (format: PlaySourceFormat | null) => boolean): TitleBlock {
  if (!sources) return { name: 'state', state };
  return preparingHere(sources, decodable) ? { name: 'preparingHere' } : { name: 'play' };
}

export function shownState(state: PlayerWorkState, today: CalendarDate): PlayerWorkState {
  return state.name === 'airs' && state.airDate < today ? { name: 'comingSoon' } : state;
}

export const isPlayable = (state: PlayerWorkState): boolean => state.name === 'playable';

type Waiting = Exclude<PlayerWorkState['name'], 'playable'>;

type Words = { label: string; sentence: string };

type Look = { icon: string; color: 'secondary' | 'neutral'; words: (movie: boolean, when: string) => Words };

const LOOKS: Record<Waiting, Look> = {
  preparing: {
    icon: 'i-lucide-hourglass',
    color: 'secondary',
    words: () => ({ label: 'Preparing for this device', sentence: 'is being prepared for this device' }),
  },
  comingSoon: { icon: 'i-lucide-clock', color: 'neutral', words: () => ({ label: 'Coming soon', sentence: 'is coming soon' }) },
  airs: {
    icon: 'i-lucide-calendar',
    color: 'neutral',
    words: (movie, when) => (movie ? { label: `Out ${when}`, sentence: `is out ${when}` } : { label: `Airs ${when}`, sentence: `airs ${when}` }),
  },
  noAirDate: {
    icon: 'i-lucide-calendar-off',
    color: 'neutral',
    words: (movie) =>
      movie ? { label: 'No release date yet', sentence: 'has no release date yet' } : { label: 'No air date yet', sentence: 'has no air date yet' },
  },
  nothingYet: {
    icon: 'i-lucide-list-x',
    color: 'neutral',
    words: (movie) =>
      movie ? { label: 'Not available yet', sentence: 'is not available yet' } : { label: 'No episodes yet', sentence: 'has no episodes yet' },
  },
};

export type StateBadge = Pick<Look, 'icon' | 'color'> & { label: string };

type Shown = Pick<Look, 'icon' | 'color'> & Words;

function shownLook(state: PlayerWorkState, kind: WorkKind, today: CalendarDate): Shown | undefined {
  const shown = shownState(state, today);
  if (shown.name === 'playable') return undefined;
  const { icon, color, words } = LOOKS[shown.name];
  return { icon, color, ...words(isMovie(kind), shown.name === 'airs' ? dayWords(shown.airDate, today) : '') };
}

export function stateBadge(state: PlayerWorkState, kind: WorkKind, today: CalendarDate): StateBadge | undefined {
  const look = shownLook(state, kind, today);
  return look && { icon: look.icon, color: look.color, label: look.label };
}

export function unitSentence(subject: string, state: PlayerWorkState, kind: WorkKind, today: CalendarDate): string | undefined {
  const look = shownLook(state, kind, today);
  return look && `${subject} ${look.sentence}`;
}
