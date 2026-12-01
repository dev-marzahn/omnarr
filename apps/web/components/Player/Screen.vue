<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitRow } from '@omnarr/contracts';

import { clock, CONTROLS_HIDE_MS, SEEK_STEP_SECONDS } from '~/lib/player';
import { decodesHere } from '~/lib/playerDevice';
import { heightMenu } from '~/lib/playerHeights';
import { frameToHold, isOverlay, switchScreen } from '~/lib/playerSession';
import { playOn, upcoming } from '~/lib/playOn';

const props = defineProps<{ unitId: Id<'units'>; startAt: number; title: string; context: string; workTitle: string }>();
const emit = defineEmits<{ leave: []; playNext: [unit: PlayerUnitRow] }>();

const root = ref<HTMLDivElement | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const player = usePlayer(
  computed(() => ({ unitId: props.unitId, startAt: props.startAt })),
  video,
);
const heightItems = computed(() => heightMenu(player.value.heights, player.value.choice, (next) => void player.value.choose(next)));

const { data: next } = useViewerQuery(api.api.player.next, () => ({ unitId: props.unitId }));
const today = useToday();
const afterThis = computed(() => next.value && upcoming(next.value, decodesHere, today.value));
const end = playOn(
  computed(() => player.value.screen === 'ended'),
  afterThis,
  (unit) => emit('playNext', unit),
);
const endScreen = end.screen;

function leave() {
  end.cancel();
  emit('leave');
}

onBeforeRouteLeave(() => {
  if (!end.counting.value) return true;
  end.cancel();
  return false;
});

const controlsShown = ref(true);
const muted = ref(false);
const dragging = ref<number>();
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function reveal() {
  controlsShown.value = true;
  clearTimeout(hideTimer);
  const { paused, buffering, heightSwitch } = player.value;
  if (!paused && !buffering && !heightSwitch) hideTimer = setTimeout(() => (controlsShown.value = false), CONTROLS_HIDE_MS);
}
watch(() => [player.value.paused, player.value.buffering, player.value.heightSwitch], reveal);

const heldFrame = ref<HTMLCanvasElement | null>(null);
const holding = ref(false);

function holdFrame(): boolean {
  const from = video.value;
  const canvas = heldFrame.value;
  if (!from || !canvas || !frameToHold(from.readyState)) return false;
  canvas.width = from.videoWidth;
  canvas.height = from.videoHeight;
  canvas.getContext('2d')?.drawImage(from, 0, 0);
  return true;
}
watch(
  () => player.value.heightSwitch !== undefined,
  (switching) => (holding.value = switching && holdFrame()),
);

const switchShown = computed(() => player.value.heightSwitch && switchScreen(player.value.heightSwitch, holding.value));
const switchLine = computed(() => (switchShown.value?.shows === 'heldFrame' ? switchShown.value.line : undefined));
const loadingShown = computed(() => player.value.screen === 'loading' || switchShown.value?.shows === 'loading');

function onPicture(event: PointerEvent) {
  if (event.pointerType === 'touch') {
    if (controlsShown.value) controlsShown.value = false;
    else reveal();
    return;
  }
  player.value.togglePlay();
  reveal();
}

const seekBy = (seconds: number) => {
  void player.value.seekTo(player.value.currentTime + seconds);
  reveal();
};

function onKey(event: KeyboardEvent) {
  end.touched();
  if (event.key === 'Escape' && end.counting.value) {
    end.cancel();
    return;
  }
  if (player.value.screen !== 'playing' || (event.target as HTMLElement | null)?.closest('input, [role="slider"]')) return;
  const actions: Record<string, () => void> = {
    ' ': () => player.value.togglePlay(),
    ArrowLeft: () => seekBy(-SEEK_STEP_SECONDS),
    ArrowRight: () => seekBy(SEEK_STEP_SECONDS),
  };
  const action = actions[event.key];
  if (!action) return;
  event.preventDefault();
  action();
  reveal();
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  clearTimeout(hideTimer);
  end.dispose();
});

function toggleMute() {
  if (!video.value) return;
  video.value.muted = !video.value.muted;
  muted.value = video.value.muted;
}

type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else if (root.value?.requestFullscreen) void root.value.requestFullscreen();
  else (video.value as IosVideo | null)?.webkitEnterFullscreen?.();
}

const sliderValue = computed(() => dragging.value ?? player.value.currentTime);
const onSlide = (value: number | number[] | undefined) => (dragging.value = Array.isArray(value) ? value[0] : value);
function commitSlide() {
  if (dragging.value !== undefined) void player.value.seekTo(dragging.value);
  dragging.value = undefined;
  reveal();
}

const overlay = computed(() => isOverlay(player.value.screen));
const buffering = computed(() => !loadingShown.value && !switchLine.value && player.value.buffering && !overlay.value);
const roundButton = 'grid place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/60';
</script>

<template>
  <div
    ref="root"
    class="dark fixed inset-0 overflow-hidden bg-black text-white [--centre-button:4rem]"
    :class="controlsShown || overlay ? '' : 'cursor-none'"
    @pointermove="reveal"
    @pointerdown="end.touched()"
  >
    <video
      v-if="player.playback"
      ref="video"
      :src="player.playback.url"
      class="absolute inset-0 size-full object-contain"
      crossorigin="anonymous"
      playsinline
      preload="metadata"
    >
      <track
        v-if="player.playback.subtitle"
        :key="player.playback.subtitle.url"
        kind="subtitles"
        :src="player.playback.subtitle.url"
        :srclang="player.playback.subtitle.language"
        :label="player.playback.subtitle.label"
      />
    </video>
    <canvas v-show="holding" ref="heldFrame" class="absolute inset-0 size-full object-contain" />
    <div v-if="switchLine" class="absolute inset-0 bg-black/50" />

    <div v-if="!overlay" class="absolute inset-0" @pointerup="onPicture" />

    <p
      v-if="player.subtitleLine && !overlay"
      class="pointer-events-none absolute inset-x-4 whitespace-pre-line text-center text-lg font-medium [text-shadow:0_1px_3px_rgb(0_0_0/0.9),0_0_8px_rgb(0_0_0/0.6)] transition-[bottom] sm:text-2xl"
      :class="controlsShown ? 'bottom-32 landscape:bottom-24' : 'bottom-12 landscape:bottom-6'"
    >
      {{ player.subtitleLine }}
    </p>

    <div
      v-if="loadingShown || switchLine"
      class="pointer-events-none absolute inset-x-0 top-1/2 flex -translate-y-1/2 flex-col items-center gap-3 px-6 text-center"
    >
      <UIcon name="i-lucide-loader-circle" class="size-10 animate-spin" />
      <p class="max-w-full text-sm text-balance break-words">{{ loadingShown ? title : switchLine }}</p>
    </div>
    <div
      v-else-if="buffering"
      class="pointer-events-none absolute inset-x-0 top-[calc(50%+var(--centre-button)/2+1rem)] flex justify-center px-6 [@media(max-height:30rem)]:top-[calc(50%-var(--centre-button)/2-1rem)] [@media(max-height:30rem)]:-translate-y-full"
      aria-hidden="true"
    >
      <p class="flex items-center gap-2 rounded-full bg-black/45 px-3 py-1.5 text-sm backdrop-blur-sm">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        Buffering…
      </p>
    </div>
    <p class="sr-only" role="status">{{ buffering ? 'Buffering…' : '' }}</p>

    <PlayerEndScreen
      v-if="endScreen"
      :end="endScreen"
      :title="title"
      :work-title="workTitle"
      :watched="player.endedWatched"
      @back="leave"
      @cancel="end.cancel()"
      @play-next="end.playNext()"
    />
    <div v-else-if="overlay" class="absolute inset-0 grid place-items-center bg-black/70 p-6 text-center">
      <div class="max-w-sm space-y-3">
        <template v-if="player.screen === 'dropped'">
          <p class="text-xl font-semibold">The connection dropped.</p>
          <p class="text-sm text-white/80">Playback goes on from {{ clock(player.currentTime) }} once it's back.</p>
        </template>
        <template v-else-if="player.screen === 'preparing'">
          <UIcon name="i-lucide-hourglass" class="size-8 text-white/80" />
          <p class="text-xl font-semibold">Preparing for this device</p>
          <p class="text-sm text-white/80">It can be played here once it's ready. Your place is kept.</p>
        </template>
        <template v-else-if="player.screen === 'notSetUp'">
          <p class="text-xl font-semibold">Playing here isn't set up yet.</p>
          <p class="text-sm text-white/80">Ask the admin to finish setting up omnarr's Player.</p>
        </template>
        <template v-else>
          <p class="text-xl font-semibold">This can't be played right now.</p>
          <p class="text-sm text-white/80">Your place is kept for next time.</p>
        </template>
        <div class="flex justify-center gap-3 pt-2">
          <UButton
            icon="i-lucide-arrow-left"
            label="Back"
            color="neutral"
            variant="outline"
            class="text-white ring-white/40 hover:bg-white/10"
            @click="leave"
          />
          <UButton v-if="player.screen === 'dropped'" icon="i-lucide-refresh-cw" label="Retry" color="neutral" @click="player.retry()" />
        </div>
      </div>
    </div>

    <Transition
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
      enter-active-class="transition-opacity"
      leave-active-class="transition-opacity duration-500"
    >
      <div v-show="controlsShown || player.screen === 'loading' || overlay" class="pointer-events-none absolute inset-0">
        <div class="pointer-events-auto absolute inset-x-0 top-0 flex items-center gap-3 bg-gradient-to-b from-black/70 to-transparent px-3 pb-8 pt-3 sm:px-5">
          <UButton
            icon="i-lucide-arrow-left"
            aria-label="Back"
            color="neutral"
            variant="link"
            size="xl"
            class="text-white hover:text-white/80"
            @click="leave"
          />
          <div class="min-w-0">
            <p class="truncate font-semibold">{{ title }}</p>
            <p class="truncate text-sm text-white/70">{{ context }}</p>
          </div>
        </div>

        <template v-if="player.screen === 'playing'">
          <div class="pointer-events-auto absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-8 sm:hidden">
            <button type="button" :class="[roundButton, 'size-12']" aria-label="Back 10 seconds" @click="seekBy(-SEEK_STEP_SECONDS)">
              <UIcon name="i-lucide-rotate-ccw" class="size-6" />
            </button>
            <button type="button" :class="[roundButton, 'size-(--centre-button)']" :aria-label="player.paused ? 'Play' : 'Pause'" @click="player.togglePlay()">
              <UIcon :name="player.paused ? 'i-lucide-play' : 'i-lucide-pause'" class="size-8" />
            </button>
            <button type="button" :class="[roundButton, 'size-12']" aria-label="Forward 10 seconds" @click="seekBy(SEEK_STEP_SECONDS)">
              <UIcon name="i-lucide-rotate-cw" class="size-6" />
            </button>
          </div>
          <button
            v-if="player.paused && !player.heightSwitch"
            type="button"
            :class="[roundButton, 'pointer-events-auto absolute left-1/2 top-1/2 hidden size-(--centre-button) -translate-x-1/2 -translate-y-1/2 sm:grid']"
            aria-label="Play"
            @click="player.togglePlay()"
          >
            <UIcon name="i-lucide-play" class="size-8" />
          </button>

          <div class="pointer-events-auto absolute inset-x-0 bottom-0 space-y-1 bg-gradient-to-t from-black/70 to-transparent px-4 pb-3 pt-10 sm:px-6">
            <div class="flex items-center gap-3 text-xs tabular-nums sm:text-sm">
              <span>{{ clock(sliderValue) }}</span>
              <USlider
                :model-value="sliderValue"
                :max="player.duration || 1"
                :step="1"
                size="sm"
                color="neutral"
                aria-label="Seek"
                class="flex-1"
                :ui="{ track: 'bg-white/25', range: 'bg-white', thumb: 'bg-white ring-white' }"
                @update:model-value="onSlide"
                @change="commitSlide"
              />
              <span>−{{ clock(Math.max(0, player.duration - sliderValue)) }}</span>
            </div>
            <div class="flex items-center gap-1">
              <div class="hidden items-center gap-1 sm:flex">
                <UButton
                  :icon="player.paused ? 'i-lucide-play' : 'i-lucide-pause'"
                  :aria-label="player.paused ? 'Play' : 'Pause'"
                  color="neutral"
                  variant="link"
                  class="text-white"
                  @click="player.togglePlay()"
                />
                <UButton
                  icon="i-lucide-rotate-ccw"
                  aria-label="Back 10 seconds"
                  color="neutral"
                  variant="link"
                  class="text-white"
                  @click="seekBy(-SEEK_STEP_SECONDS)"
                />
                <UButton
                  icon="i-lucide-rotate-cw"
                  aria-label="Forward 10 seconds"
                  color="neutral"
                  variant="link"
                  class="text-white"
                  @click="seekBy(SEEK_STEP_SECONDS)"
                />
                <UButton
                  :icon="muted ? 'i-lucide-volume-x' : 'i-lucide-volume-2'"
                  :aria-label="muted ? 'Unmute' : 'Mute'"
                  color="neutral"
                  variant="link"
                  class="text-white"
                  @click="toggleMute"
                />
              </div>
              <span class="flex-1" />
              <UDropdownMenu
                v-if="player.heights.length > 1"
                :items="heightItems"
                :content="{ side: 'top', align: 'end' }"
                :portal="root ?? true"
                :ui="{ content: 'dark', item: 'py-2 text-base' }"
              >
                <UButton :label="player.quality" trailing-icon="i-lucide-chevron-up" color="neutral" variant="link" class="text-white tabular-nums" />
              </UDropdownMenu>
              <PlayerTrackMenu
                :audio="player.audioChoices"
                :subtitles="player.tracks.subtitles"
                :picks="player.picks"
                :portal="root ?? true"
                @pick-audio="player.pickAudio"
                @pick-subtitle="player.pickSubtitle"
              />
              <UButton icon="i-lucide-maximize" aria-label="Full screen" color="neutral" variant="link" class="text-white" @click="toggleFullscreen" />
            </div>
          </div>
        </template>
      </div>
    </Transition>
  </div>
</template>
