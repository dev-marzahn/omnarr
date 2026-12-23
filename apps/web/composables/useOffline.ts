import { api } from '@omnarr/backend/api';

import { readLastViewer } from '~/lib/lastViewer';
import { browserSupport, keepScreenOn, transferInWorker, whileInFront } from '~/lib/offline/browser';
import { type OfflineDevice, type OfflineDownloads, offlineDownloads } from '~/lib/offline/downloads';
import { browserFiles } from '~/lib/offline/files';
import type { OfflineTitle, UnitId } from '~/lib/offline/record';
import { browserRecords } from '~/lib/offline/records';
import { supportFrom } from '~/lib/offline/support';
import { decodesHere } from '~/lib/playerDevice';
import { switchesAudioInPlace } from '~/lib/playerRemux';
import { reached } from '~/lib/reached';
import { rewriteStorageUrl, streamFileUrl } from '~/lib/urls';

function useSignedInViewer(): Readonly<Ref<string | undefined>> {
  const session = useNuxtApp().$auth.useSession();
  const lastViewer = readLastViewer();
  const viewerId = ref(lastViewer?.signedOut === false ? lastViewer.viewerId : undefined);
  watch(
    session,
    ({ data, error, isPending }) => {
      if (data) viewerId.value = data.user.id;
      else if (!isPending && !error) viewerId.value = undefined;
    },
    { immediate: true },
  );
  return viewerId;
}

function useThisDevice(): OfflineDevice {
  const links = useMutation(api.api.player.offlineLinks);
  const urls = useUrls();
  return {
    records: browserRecords(),
    files: browserFiles,
    server: {
      links: (unitId) => leaveOnSignOut(() => links({ unitId })),
      streamUrl: (url) => streamFileUrl(url, urls.stream),
      imageUrl: (url) => rewriteStorageUrl(url, urls.convex),
    },
    decodes: decodesHere,
    transfer: transferInWorker,
    network: window,
    keepScreenOn,
    switchesAudioInPlace: switchesAudioInPlace(),
    support: supportFrom(browserSupport),
    keepsFiles: { ask: () => navigator.storage.persist(), answered: () => navigator.storage.persisted() },
    whileInFront,
  };
}

function createOffline() {
  const device = useThisDevice();
  const viewerId = useSignedInViewer();
  const mine = shallowRef<OfflineDownloads>();
  watch(
    viewerId,
    (id) => {
      mine.value?.stop();
      mine.value = id === undefined ? undefined : offlineDownloads(id, device);
    },
    { immediate: true, flush: 'sync' },
  );

  const signedIn = () => reached(mine, (downloads) => downloads !== undefined);

  const downloads = computed(() => mine.value?.downloads.value ?? []);
  const byUnit = computed(() => new Map(downloads.value.map((download) => [download.title.unitId, download])));

  return {
    viewerId,
    support: device.support,
    downloads,
    isRead: computed(() => mine.value?.isRead.value ?? false),
    downloadOf: (unitId: UnitId) => byUnit.value.get(unitId),
    usage: computed(() => mine.value?.usage.value ?? { ownBytes: 0, othersBytes: 0 }),
    keepsFiles: computed(() => mine.value?.keepsFiles.value ?? false),
    offer: async (unitId: UnitId) => (await signedIn()).offer(unitId),
    start: async (title: OfflineTitle) => (await signedIn()).start(title),
    retry: async (unitId: UnitId) => (await signedIn()).retry(unitId),
    remove: async (unitId: UnitId) => (await signedIn()).remove(unitId),
    open: async (unitId: UnitId) => (await signedIn()).open(unitId),
    async hasDownloads() {
      const own = await signedIn();
      await reached(own.isRead, (isRead): isRead is true => isRead);
      return own.downloads.value.length > 0;
    },
  };
}

type Offline = ReturnType<typeof createOffline>;
let offline: Offline | undefined;

export function useOffline(): Offline {
  return (offline ??= effectScope(true).run(createOffline)!);
}
