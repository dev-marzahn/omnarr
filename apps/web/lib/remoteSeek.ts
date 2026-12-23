import { computed, onScopeDispose, readonly, ref, type UnwrapNestedRefs, watch } from 'vue';

import { seekStepForHold } from './focus';
import type { PlayerSession } from './playerSession';

export const SEEK_LINE_HIDE_MS = 2000;

type SeekablePlayer = Pick<UnwrapNestedRefs<PlayerSession>, 'reachedTime' | 'seekLanding' | 'seekTo'>;
type SeekCause = 'press' | 'skip';

const secondsOnTheClock = (from: number, to: number) => Math.floor(to) - Math.floor(from);

export function remoteSeek(player: () => SeekablePlayer) {
  const lineShown = ref(false);
  const movedBy = ref(0);
  const landingCause = ref<SeekCause>();
  const pressedSince = ref<number>();
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function hideLineSoon() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      lineShown.value = false;
      movedBy.value = 0;
    }, SEEK_LINE_HIDE_MS);
  }

  function endLanding() {
    if (landingCause.value === 'press') hideLineSoon();
    landingCause.value = undefined;
  }

  watch(
    () => player().seekLanding,
    (still) => {
      if (!still) endLanding();
    },
  );

  onScopeDispose(() => clearTimeout(hideTimer));

  return {
    lineShown: readonly(lineShown),
    movedBy: readonly(movedBy),
    landing: computed(() => landingCause.value !== undefined),
    keyDown: computed(() => pressedSince.value !== undefined),
    press(direction: -1 | 1, held: boolean) {
      const now = Date.now();
      if (!held || pressedSince.value === undefined) pressedSince.value = now;
      const from = player().reachedTime;
      void player().seekTo(from + direction * seekStepForHold(now - pressedSince.value));
      movedBy.value += secondsOnTheClock(from, player().reachedTime);
      lineShown.value = true;
      clearTimeout(hideTimer);
      landingCause.value = 'press';
      if (!player().seekLanding) endLanding();
    },
    release: () => (pressedSince.value = undefined),
    skip(skipStretch: () => void) {
      endLanding();
      skipStretch();
      if (player().seekLanding) landingCause.value = 'skip';
    },
  };
}
