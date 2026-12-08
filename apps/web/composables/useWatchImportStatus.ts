import { api } from '@omnarr/backend/api';

import { WATCH_IMPORT_COPY } from '~/lib/watchImport';

export function useWatchImportStatus() {
  const toast = useToast();
  const { data: status, error, isLoading } = useQuery(api.api.watchImport.status, {});
  const refreshMutation = useMutation(api.api.watchImport.refresh);
  const refreshing = ref(false);

  async function refreshNow(options?: { silent?: boolean }): Promise<string | null> {
    refreshing.value = true;
    try {
      await refreshMutation({});
      return null;
    } catch (caught) {
      const message = caught instanceof Error && caught.message ? caught.message : WATCH_IMPORT_COPY.errors.refreshFailed;
      if (!options?.silent) {
        toast.add({ title: WATCH_IMPORT_COPY.errors.refreshFailed, color: 'error', icon: 'i-lucide-triangle-alert' });
      }
      return message;
    } finally {
      refreshing.value = false;
    }
  }

  return {
    status,
    error,
    isLoading,
    refreshing,
    refreshNow,
  };
}
