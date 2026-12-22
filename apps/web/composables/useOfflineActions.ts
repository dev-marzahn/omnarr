import { OfflineDialog } from '#components';
import { inIphoneTab } from '~/lib/homeScreen';
import type { UnitId } from '~/lib/offline/record';
import { offlineActions } from '~/lib/offlineActions';
import { WHY_NOT_STARTED } from '~/lib/offlineDialogs';
import { viewOf } from '~/lib/offlineLooks';
import { steadyDownloads } from '~/lib/offlineProgress';
import { isPlayPath } from '~/lib/player';
import { ON_THIS_PHONE } from '~/lib/viewerRoutes';

function createOfflineActions() {
  const offline = useOffline();
  const overlay = useOverlay();
  const toast = useToast();
  const router = useRouter();
  const downloads = steadyDownloads(offline.downloads);
  const views = computed(() => new Map(downloads.value.map((download) => [download.title.unitId, viewOf(download, offline.usage.value)])));

  const actions = offlineActions(offline, {
    viewerId: () => offline.viewerId.value,
    ask: async (dialog) => (await overlay.create(OfflineDialog, { destroyOnClose: true, props: { dialog } }).open()) === true,
    isPlayerOpen: () => isPlayPath(router.currentRoute.value.path),
    sayKeepOpen: () => {
      const { id } = toast.add({
        title: 'Keep omnarr open while it downloads',
        description: 'If you leave, it carries on when you come back.',
        icon: 'i-lucide-smartphone',
        color: 'neutral',
        duration: 0,
        close: false,
        actions: [{ label: 'Got it', color: 'neutral', variant: 'outline' }],
      });
      return () => toast.remove(id);
    },
    sayNotStarted: (failure) =>
      toast.add({ title: "The download couldn't start", description: WHY_NOT_STARTED[failure], color: 'error', icon: 'i-lucide-triangle-alert' }),
    isIphoneTab: inIphoneTab,
    showsList: () => router.currentRoute.value.path === ON_THIS_PHONE,
    openList: () => router.push(ON_THIS_PHONE),
  });

  return { ...actions, downloads, viewFor: (unitId: UnitId) => views.value.get(unitId), offer: offline.offer };
}

type SharedOfflineActions = ReturnType<typeof createOfflineActions>;
let shared: SharedOfflineActions | undefined;

export function useOfflineActions(): SharedOfflineActions {
  return (shared ??= effectScope(true).run(createOfflineActions)!);
}
