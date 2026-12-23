import { type Ref, watch } from 'vue';

import { pause, STALLED_AFTER_MS, unlessSilent } from './timing';
import { TRY_AGAIN_MS } from './watchSync';

async function untilForgotten(forgetDeleted: () => Promise<void>, signal: AbortSignal): Promise<void> {
  const isForgotten = () =>
    forgetDeleted().then(
      () => true,
      (error: unknown) => {
        console.warn('Looking for deleted accounts failed, trying again', error);
        return false;
      },
    );
  while (!signal.aborted) {
    if ((await unlessSilent(isForgotten(), signal, (silence) => pause(STALLED_AFTER_MS, silence))) === true) return;
    await pause(TRY_AGAIN_MS, signal);
  }
}

export function whileReached(
  isReached: Readonly<Ref<boolean>>,
  viewerId: Readonly<Ref<string | undefined>>,
  forgetDeleted: () => Promise<void>,
  sync: (viewerId: string, signal: AbortSignal) => Promise<void>,
): void {
  watch(
    [isReached, viewerId],
    ([reached, viewer], _before, onCleanup) => {
      if (!reached) return;
      const ending = new AbortController();
      onCleanup(() => ending.abort());
      void untilForgotten(forgetDeleted, ending.signal);
      if (viewer !== undefined) void sync(viewer, ending.signal);
    },
    { immediate: true, flush: 'sync' },
  );
}
