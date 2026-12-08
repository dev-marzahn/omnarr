<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import { PIN_LENGTH } from '@omnarr/contracts';

import { sessionUserDisplayName } from '~/lib/tv';
import {
  appendPinDigit,
  backFromPinRoute,
  createPinManageState,
  deletePinDigit,
  managePinFlow,
  pinLockoutText,
  pinManageHeading,
  type PinManageState,
  unlockPinFlow,
} from '~/lib/tvPin';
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
const setPinMutation = useMutation(api.devices.pins.setPin);
const clearPinMutation = useMutation(api.devices.pins.clearPin);
const { $auth } = useNuxtApp();
const session = $auth.useSession();

const targetViewer = computed(() => (viewersData.value ?? []).find((viewer) => viewer.id === viewerId.value) ?? null);

const digits = ref('');
const errorMessage = ref<string | null>(null);
const lockedUntil = ref<number | null>(null);
const submitting = ref(false);
const nowTick = ref(Date.now());
const manageState = ref<PinManageState>(createPinManageState(false));
const manageInitialized = ref(false);

let tickTimer: ReturnType<typeof setInterval> | undefined;

watch(
  pinStatusData,
  (status) => {
    if (!isManageMode.value || !status || manageInitialized.value) return;
    manageInitialized.value = true;
    manageState.value = createPinManageState(status.hasPin);
  },
  { immediate: true },
);

watch(
  targetViewer,
  (viewer) => {
    if (isManageMode.value || !viewer) return;
    if (viewer.lockedUntil !== null && viewer.lockedUntil > nowTick.value) {
      lockedUntil.value = viewer.lockedUntil;
    }
  },
  { immediate: true },
);

const isLocked = computed(() => lockedUntil.value !== null && lockedUntil.value > nowTick.value);
const displayMessage = computed(() => {
  if (isLocked.value && lockedUntil.value !== null) return pinLockoutText(lockedUntil.value, nowTick.value);
  return errorMessage.value;
});

const manageHeader = computed(() => pinManageHeading(manageState.value));

const activeUsername = computed(() => {
  if (!isManageMode.value) return targetViewer.value?.username ?? '';
  return sessionUserDisplayName(session.value.data?.user, '');
});

function goBack() {
  void router.replace(backFromPinRoute({ isManageMode: isManageMode.value, viewerId: viewerId.value, returnTo: returnTo.value }));
}

async function submitUnlock(pin: string) {
  submitting.value = true;
  try {
    const outcome = await unlockPinFlow(targetViewer.value, pin, { switchViewer });
    digits.value = '';
    if (outcome.kind === 'navigate') {
      void router.replace(outcome.to);
    } else if (outcome.kind === 'wrongPin') {
      errorMessage.value = outcome.message;
    } else {
      lockedUntil.value = outcome.lockedUntil;
      errorMessage.value = null;
    }
  } finally {
    submitting.value = false;
  }
}

async function submitManage(pin: string) {
  submitting.value = true;
  try {
    const outcome = await managePinFlow(
      manageState.value,
      pin,
      { username: activeUsername.value, returnTo: returnTo.value },
      { setPin: setPinMutation, clearPin: clearPinMutation },
    );
    digits.value = '';
    if (outcome.kind === 'navigate') {
      void router.replace(outcome.to);
    } else if (outcome.kind === 'locked') {
      lockedUntil.value = outcome.lockedUntil;
      errorMessage.value = null;
    } else {
      manageState.value = outcome.state;
      errorMessage.value = outcome.message;
    }
  } finally {
    submitting.value = false;
  }
}

function onDigit(digit: string) {
  if (submitting.value || isLocked.value) return;
  errorMessage.value = null;
  const next = appendPinDigit(digits.value, digit);
  digits.value = next;
  if (next.length === PIN_LENGTH) {
    if (isManageMode.value) void submitManage(next);
    else void submitUnlock(next);
  }
}

function onDelete() {
  if (submitting.value || isLocked.value) return;
  digits.value = deletePinDigit(digits.value);
}

function onClearPin() {
  if (submitting.value || isLocked.value) return;
  digits.value = '';
  errorMessage.value = null;
  manageState.value = { ...manageState.value, step: 'clearCurrent', currentPin: null, newPin: null };
}

onMounted(() => {
  tickTimer = setInterval(() => {
    nowTick.value = Date.now();
  }, 15_000);
});

onBeforeUnmount(() => {
  if (tickTimer !== undefined) clearInterval(tickTimer);
});
</script>

<template>
  <TvScreen>
    <div class="flex flex-col items-center justify-center min-h-[calc(100vh-6.75rem)]">
      <template v-if="isManageMode">
        <h1 class="text-[4rem] font-bold leading-tight text-white text-center">
          {{ manageHeader.heading }}
        </h1>
        <p class="mt-[0.75rem] text-[1.75rem] text-slate-300 text-center">
          {{ manageHeader.prompt }}
        </p>
      </template>

      <template v-else>
        <span class="size-[10rem] rounded-full bg-slate-700 flex items-center justify-center text-[4rem] font-bold text-white">
          {{ viewerInitial(activeUsername) }}
        </span>
        <h1 class="mt-[1.25rem] text-[2rem] font-semibold text-white text-center">
          {{ activeUsername }}
        </h1>
        <p class="mt-[0.5rem] text-[1.75rem] text-slate-300 text-center">Enter your PIN</p>
      </template>

      <TvPinKeypad
        :digits-length="digits.length"
        :message="displayMessage"
        :disabled="isLocked || submitting"
        :show-clear-button="isManageMode && manageHeader.showClearButton"
        @digit="onDigit"
        @delete="onDelete"
        @clear-pin="onClearPin"
        @back="goBack"
      />
    </div>
  </TvScreen>
</template>
