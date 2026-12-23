import { type Ref, watch } from 'vue';

type SessionAnswer = { data: unknown; refetch(): Promise<void> };

export function askForSessionOnceReached(session: Readonly<Ref<SessionAnswer>>, isReached: Readonly<Ref<boolean>>): void {
  const askIfUnknown = (reached: boolean) => {
    if (reached && !session.value.data) void session.value.refetch();
  };
  watch(isReached, askIfUnknown, { flush: 'sync' });
}
