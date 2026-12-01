import type { PlayableSources, PlayerNext, PlayerUnitRow, PlaySourceFormat } from '@omnarr/contracts';
import { computed, type Ref, ref, watch } from 'vue';

import { episodeCode } from './player';
import { preparingHere } from './playerFormats';
import type { CalendarDate } from './viewerDates';
import { stateBadge, unitSentence } from './viewerStates';

export const COUNTDOWN_SECONDS = 10;
export const STILL_WATCHING_AFTER = 3;
const SECOND_MS = 1000;

export type Upcoming =
  | { name: 'nothing' }
  | { name: 'seriesDone' }
  | { name: 'waiting'; unit: PlayerUnitRow; sentence: string; icon: string }
  | { name: 'playable'; unit: PlayerUnitRow };

const CANT_PLAY = { sentence: "can't be played right now", icon: 'i-lucide-circle-alert' };

function waiting(unit: PlayerUnitRow, sources: PlayableSources | undefined, decodable: (format: PlaySourceFormat | null) => boolean, today: CalendarDate) {
  const subject = episodeCode(unit);
  const state = unit.state.name === 'playable' && sources && preparingHere(sources, decodable) ? { name: 'preparing' as const } : unit.state;
  const sentence = unitSentence(subject, state, 'series', today);
  const badge = stateBadge(state, 'series', today);
  return { name: 'waiting' as const, unit, sentence: `${sentence ?? `${subject} ${CANT_PLAY.sentence}`}.`, icon: badge?.icon ?? CANT_PLAY.icon };
}

export function upcoming(next: PlayerNext, decodable: (format: PlaySourceFormat | null) => boolean, today: CalendarDate): Upcoming {
  if (next.name !== 'episode') return next;
  const { unit, playable } = next;
  if (unit.state.name === 'playable' && playable && !preparingHere(playable, decodable)) return { name: 'playable', unit };
  return waiting(unit, playable, decodable, today);
}

export type EndScreen =
  | { name: 'over' }
  | Extract<Upcoming, { name: 'seriesDone' | 'waiting' }>
  | { name: 'countdown'; unit: PlayerUnitRow; secondsLeft: number }
  | { name: 'offer'; unit: PlayerUnitRow; stillWatching: boolean };

export function playOn(ended: Readonly<Ref<boolean>>, next: Readonly<Ref<Upcoming | undefined>>, play: (unit: PlayerUnitRow) => void) {
  const secondsLeft = ref<number>();
  const stillWatching = ref(false);
  let playedOnUntouched = 0;
  let decided = false;
  let ticker: ReturnType<typeof setInterval> | undefined;

  function stopCountdown() {
    clearInterval(ticker);
    ticker = undefined;
    secondsLeft.value = undefined;
  }

  function playOnNow() {
    const shown = next.value;
    stopCountdown();
    if (shown?.name !== 'playable') return;
    playedOnUntouched += 1;
    play(shown.unit);
  }

  function tick() {
    secondsLeft.value = (secondsLeft.value ?? COUNTDOWN_SECONDS) - 1;
    if (secondsLeft.value <= 0) playOnNow();
  }

  function decide() {
    decided = true;
    if (playedOnUntouched >= STILL_WATCHING_AFTER) {
      stillWatching.value = true;
      return;
    }
    secondsLeft.value = COUNTDOWN_SECONDS;
    ticker = setInterval(tick, SECOND_MS);
  }

  watch(
    ended,
    (isEnded) => {
      if (isEnded) return;
      stopCountdown();
      stillWatching.value = false;
      decided = false;
    },
    { flush: 'sync' },
  );

  watch(
    () => ended.value && next.value?.name === 'playable',
    (ready) => {
      if (ready && !decided) decide();
      if (!ready) stopCountdown();
    },
    { flush: 'sync', immediate: true },
  );

  const screen = computed<EndScreen | undefined>(() => {
    if (!ended.value) return undefined;
    const shown = next.value;
    if (!shown || shown.name === 'nothing') return { name: 'over' };
    if (shown.name !== 'playable') return shown;
    if (secondsLeft.value !== undefined) return { name: 'countdown', unit: shown.unit, secondsLeft: secondsLeft.value };
    return { name: 'offer', unit: shown.unit, stillWatching: stillWatching.value };
  });

  return {
    screen,
    counting: computed(() => secondsLeft.value !== undefined),
    cancel: stopCountdown,
    playNext() {
      const shown = next.value;
      stopCountdown();
      playedOnUntouched = 0;
      if (shown?.name === 'playable') play(shown.unit);
    },
    touched() {
      playedOnUntouched = 0;
    },
    dispose: stopCountdown,
  };
}

export type PlayOn = ReturnType<typeof playOn>;
