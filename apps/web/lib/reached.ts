import { type Ref, watch } from 'vue';

export async function reached<T, Wanted extends T>(source: Readonly<Ref<T>>, isWanted: (value: T) => value is Wanted, signal?: AbortSignal): Promise<Wanted> {
  const { value } = source;
  if (isWanted(value)) return value;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const giveUp = () => {
      stopWatching();
      reject(signal?.reason as Error);
    };
    const stopWatching = watch(
      source,
      (changed) => {
        if (!isWanted(changed)) return;
        stopWatching();
        signal?.removeEventListener('abort', giveUp);
        resolve(changed);
      },
      { flush: 'sync' },
    );
    signal?.addEventListener('abort', giveUp);
  });
}
