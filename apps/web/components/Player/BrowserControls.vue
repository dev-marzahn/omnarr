<script setup lang="ts">
import type { UnwrapNestedRefs } from 'vue';

import { clock, CONTROLS_HIDE_MS, SEEK_STEP_SECONDS } from '~/lib/player';
import { heightMenu } from '~/lib/playerHeights';
import type { PlayerSession } from '~/lib/playerSession';
import type { PlayOn } from '~/lib/playOn';

const props = defineProps<{
  player: UnwrapNestedRefs<PlayerSession>;
  end: PlayOn;
  root: HTMLDivElement | null;
  video: HTMLVideoElement | null;
  title: string;
  context: string;
  workTitle: string;
  buffering: boolean;
  loadingShown: boolean;
  switchLine: string | undefined;
  overlay: boolean;
}>();

const emit = defineEmits<{ leave: [] }>();

const heightItems = computed(() => heightMenu(props.player.heights, props.player.choice, (next) => void props.player.choose(next)));
const endScreen = computed(() => props.end.screen.value);

const controlsShown = ref(true);
const muted = ref(false);
const dragging = ref<number>();
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function reveal() {
  controlsShown.value = true;
  clearTimeout(hideTimer);
  const { paused, buffering, heightSwitch } = props.player;
  if (!paused && !buffering && !heightSwitch) hideTimer = setTimeout(() => (controlsShown.value = false), CONTROLS_HIDE_MS);
}
watch(() => [props.player.paused, props.player.buffering, props.player.heightSwitch], reveal);

function onPicture(event: PointerEvent) {
  if (event.pointerType === 'touch') {
    if (controlsShown.value) controlsShown.value = false;
    else reveal();
    return;
  }
  props.player.togglePlay();
  reveal();
}

const seekBy = (seconds: number) => {
  void props.player.seekTo(props.player.currentTime + seconds);
  reveal();
};

function onKey(event: KeyboardEvent) {
  props.end.touched();
  if (event.key === 'Escape' && props.end.counting.value) {
    props.end.cancel();
    return;
  }
  if (props.player.screen !== 'playing' || (event.target as HTMLElement | null)?.closest('input, [role="slider"]')) return;
  const actions: Record<string, () => void> = {
    ' ': () => props.player.togglePlay(),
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
});

function toggleMute() {
  if (!props.video) return;
  props.video.muted = !props.video.muted;
  muted.value = props.video.muted;
}

type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else if (props.root?.requestFullscreen) void props.root.requestFullscreen();
  else (props.video as IosVideo | null)?.webkitEnterFullscreen?.();
}

const sliderValue = computed(() => dragging.value ?? props.player.currentTime);
const onSlide = (value: number | number[] | undefined) => (dragging.value = Array.isArray(value) ? value[0] : value);
function commitSlide() {
  if (dragging.value !== undefined) void props.player.seekTo(dragging.value);
  dragging.value = undefined;
  reveal();
}

const roundButton = 'grid place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/60';
</script>

<template>
  <div class="absolute inset-0" :class="controlsShown || overlay ? '' : 'cursor-none'" @pointermove="reveal" @pointerdown="end.touched()">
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
      @back="emit('leave')"
      @cancel="end.cancel()"
      @play-next="end.playNext()"
    />
    <div v-else-if="overlay" class="absolute inset-0 grid place-items-center bg-black/70 p-6 text-center">
      <div class="max-w-sm space-y-3">
        <PlayerStatusCopy :screen="player.screen" :current-time="player.currentTime" />
        <div class="flex justify-center gap-3 pt-2">
          <UButton
            icon="i-lucide-arrow-left"
            label="Back"
            color="neutral"
            variant="outline"
            class="text-white ring-white/40 hover:bg-white/10"
            @click="emit('leave')"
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
            @click="emit('leave')"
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
