import { computed, onScopeDispose, readonly, ref, type UnwrapNestedRefs, watch } from 'vue';

import { seekStepForHold } from './focus';
import type { PlayerSession } from './playerSession';

export const SEEK_LINE_HIDE_MS = 2000;

type SeekablePlayer = Pick<UnwrapNestedRefs<PlayerSession>, 'reachedTime' | 'seekLanding' | 'seekTo'>;

export function remoteSeek(player: () => SeekablePlayer) {
  const lineShown = ref(false);
  const movedBy = ref(0);
  const landing = ref(false);
  const pressedSince = ref<number>();
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function hideLineOnceLanded() {
    clearTimeout(hideTimer);
    if (landing.value) return;
    hideTimer = setTimeout(() => {
      lineShown.value = false;
      movedBy.value = 0;
    }, SEEK_LINE_HIDE_MS);
  }

  function endLanding() {
    if (!landing.value) return;
    landing.value = false;
    hideLineOnceLanded();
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
    landing: readonly(landing),
    keyDown: computed(() => pressedSince.value !== undefined),
    press(direction: -1 | 1, held: boolean) {
      const now = Date.now();
      if (!held || pressedSince.value === undefined) pressedSince.value = now;
      const step = direction * seekStepForHold(now - pressedSince.value);
      void player().seekTo(player().reachedTime + step);
      movedBy.value += step;
      lineShown.value = true;
      landing.value = player().seekLanding;
      hideLineOnceLanded();
    },
    release: () => (pressedSince.value = undefined),
    endLanding,
  };
}
