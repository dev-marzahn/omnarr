import type { WatchImportStatusResponse } from '@omnarr/contracts';

import { createWatchImportInspector } from '~/lib/watchImport';

export function useWatchImportInspect(
  status: Ref<WatchImportStatusResponse | undefined>,
  refreshNow: (options?: { silent?: boolean }) => Promise<string | null>,
  options: { onOpen: boolean },
) {
  const role = useRole();
  const inspectError = ref<string | null>(null);
  const inspectTimedOut = ref(false);

  const inspector = createWatchImportInspector({
    refresh: refreshNow,
    onOpen: options.onOpen,
    onChange: (next) => {
      inspectError.value = next.inspectError;
      inspectTimedOut.value = next.inspectTimedOut;
    },
  });

  watch(
    [status, role],
    ([value, currentRole]) => {
      inspector.onStatus(value, currentRole);
    },
    { immediate: true },
  );

  onBeforeUnmount(() => inspector.dispose());

  return {
    inspectError,
    inspectTimedOut,
    onRunAgain: () => inspector.onRunAgain(),
    retry: () => inspector.retry(),
  };
}
