<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import type { FocusZone } from '~/lib/focus';
import { type CodeScreenState, createCodePoller, displayLinkAddress, displayServerHost, linkQrUrl, parseTvDeviceInfo } from '~/lib/tvCodePoller';
import { TV_WHO_PATH } from '~/lib/tvLaunch';

definePageMeta({ layout: false });

const route = useRoute();
const router = useRouter();
const requestCode = useMutation(api.devices.code.requestCode);
const pollCode = useMutation(api.devices.code.pollCode);
const store = useDeviceStore();
const { set: setDeviceToken } = useDeviceToken();
const { canChangeServer, changeServer } = useDeviceActions();

const fromPicker = computed(() => route.query.from === 'who');
const origin = ref(typeof window !== 'undefined' ? window.location.origin : '');
const state = ref<CodeScreenState>({ status: 'loading' });
const backContainer = ref<HTMLElement | null>(null);

const displayCode = computed(() => {
  if (state.value.status === 'showing') return state.value.code;
  if (state.value.status === 'unreachable' && state.value.code) return state.value.code;
  return '····-····';
});

const qrUrl = computed(() => (origin.value && state.value.status === 'showing' ? linkQrUrl(origin.value, state.value.code) : null));
const linkAddress = computed(() => (origin.value ? displayLinkAddress(origin.value) : ''));
const serverHost = computed(() => (origin.value ? displayServerHost(origin.value) : 'omnarr'));

let poller: ReturnType<typeof createCodePoller> | undefined;

function returnToPicker() {
  void router.replace(`${TV_WHO_PATH}?focus=add`);
}

const backZones = computed<FocusZone[]>(() => (fromPicker.value ? [{ id: 'back', orientation: 'horizontal', items: [{ id: 'back' }] }] : []));

const backScope = useFocusScope({
  active: computed(() => fromPicker.value && state.value.status !== 'unreachable'),
  zones: backZones,
  container: backContainer,
  initial: () => ({ zoneId: 'back', itemId: 'back' }),
  onSelect() {
    returnToPicker();
    return true;
  },
  onBack() {
    returnToPicker();
    return true;
  },
});

onMounted(() => {
  origin.value = window.location.origin;
  poller = createCodePoller({
    requestCode,
    pollCode,
    exchangeSession: exchangeDeviceSession,
    store: {
      getToken: () => store.getToken(),
      setToken: (token) => setDeviceToken(token),
      setLastViewerId: (viewerId) => store.setLastViewerId(viewerId),
      markLaunched: () => store.markLaunched(),
    },
    deviceInfo: parseTvDeviceInfo(navigator.userAgent),
    onState: (next) => {
      state.value = next;
    },
    onApproved: () => {
      void router.replace('/watch');
    },
  });
  poller.start();
});

onBeforeUnmount(() => {
  poller?.stop();
});

function retry() {
  poller?.retry();
}
</script>

<template>
  <TvScreen>
    <div ref="backContainer" class="flex flex-col h-[calc(100vh-6.75rem)]">
      <div class="h-[4.5rem] flex items-center">
        <button v-if="fromPicker" :ref="(el) => backScope.register('back', 'back', el)" type="button" data-tv-code-back class="tv-btn" @click="returnToPicker">
          <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
          Back
        </button>

        <div v-else class="flex items-center gap-[1rem]">
          <span class="size-[3rem] rounded-[0.75rem] bg-white text-slate-950 grid place-items-center">
            <UIcon name="i-lucide-play" class="size-[1.75rem]" />
          </span>
          <span class="text-[2.25rem] font-bold text-white tracking-tight">omnarr</span>
        </div>
      </div>

      <div class="flex-1 flex items-center justify-between gap-[5rem]">
        <div class="max-w-[58rem]">
          <h1 class="text-[4rem] font-bold leading-tight text-white">Sign in with your phone</h1>
          <p class="mt-[2.5rem] text-[1.75rem] text-slate-200">On a phone signed in to omnarr, open</p>
          <p class="mt-[0.75rem] min-h-[3.5rem] font-mono text-[2.75rem] font-semibold text-white break-all">
            {{ linkAddress }}
          </p>
          <p class="mt-[2.5rem] text-[1.75rem] text-slate-200">and enter</p>
          <div class="mt-[1.25rem] inline-block rounded-[1rem] bg-slate-800 px-[2.5rem] py-[1.5rem]">
            <span data-tv-code-value class="font-mono text-[7.5rem] font-semibold leading-none tracking-[0.12em] text-white">
              {{ displayCode }}
            </span>
          </div>
        </div>

        <div class="flex flex-col items-center shrink-0">
          <TvQrCode v-if="qrUrl" :value="qrUrl" />
          <div v-else class="w-[32.5rem] h-[32.5rem] rounded-[1rem] bg-slate-800 animate-pulse" />
          <p class="mt-[1.5rem] text-[1.5rem] text-slate-400 text-center">Or scan this with your phone</p>
        </div>
      </div>
    </div>

    <TvConfirmDialog
      :open="state.status === 'unreachable'"
      title="Can't reach omnarr"
      :description="`${serverHost} doesn't answer. The code shows again once it does.`"
      primary-label="Try again"
      :secondary-label="canChangeServer() ? 'Change server' : undefined"
      :let-back-exit="true"
      @primary="retry"
      @secondary="changeServer"
    />
  </TvScreen>
</template>
