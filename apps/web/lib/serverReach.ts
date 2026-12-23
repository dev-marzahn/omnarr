import { readonly, type Ref, ref, watch } from 'vue';

export const SILENT_AFTER_MS = 5_000;

export type PhoneNetwork = EventTarget & { navigator: Pick<Navigator, 'onLine'> };

export function serverReach(isAnswering: Readonly<Ref<boolean>>, network: PhoneNetwork, alreadyWaitedMs = 0): Readonly<Ref<boolean>> {
  const isReached = ref(true);
  let silence: ReturnType<typeof setTimeout> | undefined;
  let silentAfterMs = SILENT_AFTER_MS - alreadyWaitedMs;

  function settle(reached: boolean): void {
    clearTimeout(silence);
    silence = undefined;
    silentAfterMs = SILENT_AFTER_MS;
    isReached.value = reached;
  }

  function follow(): void {
    if (!network.navigator.onLine) settle(false);
    else if (isAnswering.value) settle(true);
    else silence ??= setTimeout(() => settle(false), silentAfterMs);
  }

  network.addEventListener('online', follow);
  network.addEventListener('offline', follow);
  watch(isAnswering, follow, { immediate: true, flush: 'sync' });
  return readonly(isReached);
}
