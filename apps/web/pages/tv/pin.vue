<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { sessionUserDisplayName } from '~/lib/tv';
import { backFromPinRoute, pinEntry, pinManagement, pinUnlock } from '~/lib/tvPin';
import { viewerInitial } from '~/lib/tvWho';

definePageMeta({ layout: false });

const route = useRoute();
const router = useRouter();
const { data: viewersData } = useDeviceViewers();
const { switchViewer } = useDeviceActions();

const isManageMode = computed(() => route.query.mode === 'manage');
const viewerId = computed(() => (typeof route.query.viewerId === 'string' ? route.query.viewerId : ''));
const returnTo = computed(() => {
  const value = route.query.returnTo;
  return typeof value === 'string' && value.startsWith('/watch') ? value : '/watch';
});

const { data: pinStatusData } = useQuery(
  api.devices.pins.pinStatus,
  computed(() => (isManageMode.value ? {} : 'skip')),
);
const { $auth } = useNuxtApp();
const session = $auth.useSession();

const { viewer: targetViewer, submitPin: submitUnlock } = pinUnlock(
  () => viewersData.value,
  () => viewerId.value,
  { switchViewer },
);

const activeUsername = computed(() => {
  if (!isManageMode.value) return targetViewer.value?.username ?? '';
  return sessionUserDisplayName(session.value.data?.user, '');
});

const {
  header: manageHeader,
  submitPin: submitManage,
  askToClear,
} = pinManagement(
  () => pinStatusData.value,
  () => ({ username: activeUsername.value, returnTo: returnTo.value }),
  { setPin: useMutation(api.devices.pins.setPin), clearPin: useMutation(api.devices.pins.clearPin) },
);

const { digits, message, disabled, press, erase, restart, lock } = pinEntry(
  () => (isManageMode.value ? submitManage.value : submitUnlock.value),
  (to) => void router.replace(to),
);

watch(
  targetViewer,
  (viewer) => {
    if (!isManageMode.value && viewer?.lockedUntil) lock(viewer.lockedUntil);
  },
  { immediate: true },
);

function goBack() {
  void router.replace(backFromPinRoute({ isManageMode: isManageMode.value, viewerId: viewerId.value, returnTo: returnTo.value }));
}

function onClearPin() {
  restart();
  askToClear();
}
</script>

<template>
  <TvScreen>
    <div class="flex flex-col items-center justify-center min-h-[calc(100vh-6.75rem)]">
      <template v-if="isManageMode">
        <h1 class="text-[4rem] font-bold leading-tight text-white text-center">
          {{ manageHeader.heading }}
        </h1>
        <p class="mt-[0.75rem] text-[1.75rem] text-slate-300 text-center">
          {{ manageHeader.prompt ?? '\u00a0' }}
        </p>
      </template>

      <template v-else>
        <span class="size-[10rem] rounded-full bg-slate-700 flex items-center justify-center text-[4rem] font-bold text-white">
          {{ viewerInitial(activeUsername) }}
        </span>
        <h1 class="mt-[1.25rem] text-[2rem] font-semibold text-white text-center">
          {{ activeUsername || '\u00a0' }}
        </h1>
        <p class="mt-[0.5rem] text-[1.75rem] text-slate-300 text-center">Enter your PIN</p>
      </template>

      <TvPinKeypad
        :digits-length="digits.length"
        :message="message"
        :disabled="disabled"
        :show-clear-button="isManageMode && manageHeader.showClearButton"
        @digit="press"
        @delete="erase"
        @clear-pin="onClearPin"
        @back="goBack"
      />
    </div>
  </TvScreen>
</template>
