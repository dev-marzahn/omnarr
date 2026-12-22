import { type Ref, ref } from 'vue';

export type OfflineSupport = 'supported' | 'needsHttps' | 'noStorage';

const CHECK_AGAIN_MS = 30_000;

export function supportFrom(check: () => Promise<OfflineSupport>): Readonly<Ref<OfflineSupport | undefined>> {
  const support = ref<OfflineSupport>();
  async function ask(): Promise<void> {
    try {
      support.value = await check();
    } catch {
      support.value = 'noStorage';
      setTimeout(() => void ask(), CHECK_AGAIN_MS);
    }
  }
  void ask();
  return support;
}
