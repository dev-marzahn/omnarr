<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitRow } from '@omnarr/contracts';

import { decodesHere } from '~/lib/playerDevice';
import { frameToHold, isOverlay, switchScreen } from '~/lib/playerSession';
import { playOn, upcoming } from '~/lib/playOn';

const props = defineProps<{ unitId: Id<'units'>; startAt: number; title: string; context: string; workTitle: string }>();
const emit = defineEmits<{ leave: []; playNext: [unit: PlayerUnitRow] }>();
const isTv = useTv();

const root = ref<HTMLDivElement | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const player = usePlayer(
  computed(() => ({ unitId: props.unitId, startAt: props.startAt })),
  video,
);

const { data: next } = useViewerQuery(api.api.player.next, () => ({ unitId: props.unitId }));
const today = useToday();
const afterThis = computed(() => next.value && upcoming(next.value, decodesHere, today.value));
const end = playOn(
  computed(() => player.value.screen === 'ended'),
  afterThis,
  (unit) => emit('playNext', unit),
);

function leave() {
  end.cancel();
  emit('leave');
}

onBeforeRouteLeave(() => {
  if (!end.counting.value) return true;
  end.cancel();
  return false;
});

onBeforeUnmount(() => end.dispose());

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
const overlay = computed(() => isOverlay(player.value.screen));
const buffering = computed(() => !loadingShown.value && !switchLine.value && player.value.buffering && !overlay.value);
</script>

<template>
  <div ref="root" class="dark fixed inset-0 overflow-hidden bg-black text-white [--centre-button:4rem]">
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

    <PlayerTvOverlay
      v-if="isTv"
      :player="player"
      :end="end"
      :title="title"
      :context="context"
      :work-title="workTitle"
      :buffering="buffering"
      :loading-shown="loadingShown"
      :switch-line="switchLine"
      :overlay="overlay"
      @leave="leave"
    />
    <PlayerBrowserControls
      v-else
      :player="player"
      :end="end"
      :root="root"
      :video="video"
      :title="title"
      :context="context"
      :work-title="workTitle"
      :buffering="buffering"
      :loading-shown="loadingShown"
      :switch-line="switchLine"
      :overlay="overlay"
      @leave="leave"
    />
  </div>
</template>
