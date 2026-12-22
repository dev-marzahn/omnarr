<script setup lang="ts">
import type { UnwrapNestedRefs } from 'vue';

import {
  classifyTvKey,
  createRepeatGate,
  type FocusTarget,
  type FocusZone,
  formatSeekDelta,
  resolveHiddenPlayerKey,
  seekStepForHold,
  tracksMenuEdge,
  type TvDirection,
  type TvKey,
} from '~/lib/focus';
import { clock, SEEK_STEP_SECONDS } from '~/lib/player';
import { heightMenu } from '~/lib/playerHeights';
import type { PlayerSession } from '~/lib/playerSession';
import { audioLabel, subtitleLabel } from '~/lib/playerTracks';
import type { PlayOn } from '~/lib/playOn';
import { scrubMarks, skipping } from '~/lib/skip';

const TV_CONTROLS_HIDE_MS = 5000;
const TV_SEEK_HUD_HIDE_MS = 2000;
const PLAY_PAUSE: FocusTarget = { zoneId: 'buttons', itemId: 'playPause' };
const SCRUB: FocusTarget = { zoneId: 'scrub', itemId: 'scrub' };
const SKIP: FocusTarget = { zoneId: 'skip', itemId: 'skip' };

const props = defineProps<{
  player: UnwrapNestedRefs<PlayerSession>;
  end: PlayOn;
  title: string;
  context: string;
  workTitle: string;
  buffering: boolean;
  loadingShown: boolean;
  switchLine: string | undefined;
  overlay: boolean;
}>();

const emit = defineEmits<{ leave: [] }>();
const { $heldKeys } = useNuxtApp();

type OpenMenu = 'none' | 'tracks' | 'heights';
type Controls = 'hidden' | 'broughtUpByBuffering' | 'inUse';

const controls = ref<Controls>('hidden');
const controlsShown = computed(() => controls.value !== 'hidden');
const seekHudShown = ref(false);
const seekDelta = ref(0);
const openMenu = ref<OpenMenu>('none');
const container = ref<HTMLElement | null>(null);
const menuContainer = ref<HTMLElement | null>(null);
const overlayContainer = ref<HTMLElement | null>(null);

let hideTimer: ReturnType<typeof setTimeout> | undefined;
let seekTimer: ReturnType<typeof setTimeout> | undefined;
const seekHoldStart = ref<number>();
const seekRepeatGate = createRepeatGate();

const {
  covered: skipCovered,
  skip,
  press: pressSkip,
} = skipping(() => props.player, props.end, {
  seeking: () => seekHoldStart.value !== undefined,
  inMenu: () => openMenu.value !== 'none',
});
const skipLeads = computed(() => skip.value !== undefined && controls.value !== 'inUse');
const marks = computed(() => scrubMarks(props.player.markers, props.player.duration));

const endScreen = computed(() => props.end.screen.value);
const hasTracksMenu = computed(() => props.player.audioChoices.length > 0 || props.player.tracks.subtitles.length > 0);
const hasHeightsMenu = computed(() => props.player.heights.length > 1);
const scrubPercent = computed(() => (props.player.duration > 0 ? Math.max(0, Math.min(100, (props.player.currentTime / props.player.duration) * 100)) : 0));

const audioEntries = computed(() =>
  props.player.audioChoices.map((track, index) => ({
    id: `audio-${index}`,
    index,
    label: audioLabel(track),
    checked: props.player.picks.audio === index,
  })),
);

const subtitleEntries = computed(() => [
  {
    id: 'subtitle-off',
    index: null as number | null,
    label: { name: 'Off', details: [] as string[] },
    checked: props.player.picks.subtitle === null,
  },
  ...props.player.tracks.subtitles.map((track, index) => ({
    id: `subtitle-${index}`,
    index: index as number | null,
    label: subtitleLabel(track),
    checked: props.player.picks.subtitle === index,
  })),
]);

const heightEntries = computed(() =>
  heightMenu(props.player.heights, props.player.choice, (next) => void props.player.choose(next)).map((item) => ({
    id: item.label,
    label: item.label,
    checked: item.checked,
    pick: item.onSelect,
  })),
);

function scheduleHide() {
  clearTimeout(hideTimer);
  if (!props.player.paused && !props.buffering && openMenu.value === 'none') {
    hideTimer = setTimeout(() => {
      controls.value = 'hidden';
    }, TV_CONTROLS_HIDE_MS);
  }
}

const focusOnceShown = (target: FocusTarget) => void nextTick(() => controlsScope.focusTarget(target));

function showControls() {
  controls.value = 'inUse';
  scheduleHide();
  focusOnceShown(PLAY_PAUSE);
}

function hideControls() {
  clearTimeout(hideTimer);
  openMenu.value = 'none';
  controls.value = 'hidden';
}

function performSeek(direction: -1 | 1, repeat: boolean) {
  const now = Date.now();
  if (!repeat || seekHoldStart.value === undefined) seekHoldStart.value = now;
  const step = repeat ? seekStepForHold(now - seekHoldStart.value) : SEEK_STEP_SECONDS;
  const delta = direction * step;
  const nextTime = Math.max(0, Math.min(props.player.duration || Number.MAX_SAFE_INTEGER, props.player.currentTime + delta));
  void props.player.seekTo(nextTime);

  seekDelta.value += delta;
  seekHudShown.value = true;
  clearTimeout(seekTimer);
  seekTimer = setTimeout(() => {
    seekHudShown.value = false;
    seekDelta.value = 0;
  }, TV_SEEK_HUD_HIDE_MS);

  if (controlsShown.value) scheduleHide();
}

function handleMediaKey(key: Exclude<TvKey, TvDirection | 'select' | 'back'>): boolean {
  if (key === 'playPause' || key === 'play' || key === 'pause') {
    props.player.togglePlay();
    scheduleHide();
    return true;
  }
  if (key === 'rewind') {
    performSeek(-1, false);
    return true;
  }
  if (key === 'fastForward') {
    performSeek(1, false);
    return true;
  }
  return false;
}

watch(
  () => [props.player.paused, props.buffering] as const,
  ([isPaused, isBuffering], [wasPaused]) => {
    const pausedWhilePlaying = isPaused && !wasPaused && props.player.screen === 'playing';
    if (pausedWhilePlaying && controls.value !== 'inUse') showControls();
    else if (isBuffering && !controlsShown.value) controls.value = 'broughtUpByBuffering';
    if (controlsShown.value) scheduleHide();
  },
);

watch(
  () => props.player.screen,
  (screen) => {
    if (screen !== 'playing') hideControls();
  },
);

const controlZones = computed<FocusZone[]>(() => {
  if (openMenu.value !== 'none' || props.player.screen !== 'playing') return [];
  const skipZone: FocusZone[] = skip.value ? [{ id: 'skip', orientation: 'horizontal', items: [{ id: 'skip' }] }] : [];
  if (!controlsShown.value) return skipZone;
  const buttons: { id: string }[] = [{ id: 'playPause' }];
  if (hasTracksMenu.value) buttons.push({ id: 'tracks' });
  if (hasHeightsMenu.value) buttons.push({ id: 'heights' });
  return [{ id: 'scrub', orientation: 'horizontal', items: [{ id: 'scrub' }] }, { id: 'buttons', orientation: 'horizontal', items: buttons }, ...skipZone];
});

const controlsScope = useFocusScope({
  active: computed(
    () => controlsShown.value && !skipLeads.value && openMenu.value === 'none' && props.player.screen === 'playing' && !endScreen.value && !props.overlay,
  ),
  zones: controlZones,
  container,
  initial: () => PLAY_PAUSE,
  onAnyKey(_key, held) {
    if (!held) controls.value = 'inUse';
  },
  onEdge(zoneId, _itemId, direction) {
    scheduleHide();
    if (zoneId === 'buttons' && direction === 'up') return SCRUB;
    if (zoneId === 'scrub' && direction === 'down') return PLAY_PAUSE;
    if (zoneId === 'scrub' && direction === 'up') return SKIP;
    if (zoneId === 'skip' && direction === 'down') return SCRUB;
    if (zoneId === 'scrub' && direction === 'left') {
      performSeek(-1, false);
      return 'handled';
    }
    if (zoneId === 'scrub' && direction === 'right') {
      performSeek(1, false);
      return 'handled';
    }
    return undefined;
  },
  onSelect(zoneId, itemId) {
    scheduleHide();
    if (zoneId === 'scrub') return true;
    if (zoneId === 'skip') {
      pressSkip();
      return true;
    }
    if (itemId === 'playPause') {
      props.player.togglePlay();
      return true;
    }
    if (itemId === 'tracks') {
      openMenu.value = 'tracks';
      clearTimeout(hideTimer);
      return true;
    }
    if (itemId === 'heights') {
      openMenu.value = 'heights';
      clearTimeout(hideTimer);
      return true;
    }
    return true;
  },
  onMediaKey: handleMediaKey,
  onBack() {
    hideControls();
    return true;
  },
});

watch(skipLeads, (leads) => {
  if (leads) focusOnceShown(SKIP);
});

const focusLostWithSkip = computed(() => controlsShown.value && !skip.value && controlsScope.focusedZoneId.value === SKIP.zoneId);
watch(focusLostWithSkip, (lost) => {
  if (lost) focusOnceShown(PLAY_PAUSE);
});

const menuZones = computed<FocusZone[]>(() => {
  if (openMenu.value === 'tracks') {
    const list: FocusZone[] = [];
    if (audioEntries.value.length > 0) list.push({ id: 'audio', orientation: 'vertical', items: audioEntries.value.map((e) => ({ id: e.id })) });
    if (props.player.tracks.subtitles.length > 0)
      list.push({ id: 'subtitles', orientation: 'vertical', items: subtitleEntries.value.map((e) => ({ id: e.id })) });
    return list;
  }
  if (openMenu.value === 'heights') {
    return [{ id: 'heights', orientation: 'vertical', items: heightEntries.value.map((e) => ({ id: e.id })) }];
  }
  return [];
});

const menuScope = useFocusScope({
  active: computed(() => openMenu.value !== 'none' && props.player.screen === 'playing'),
  zones: menuZones,
  container: menuContainer,
  initial: () => {
    if (openMenu.value === 'tracks') {
      const activeAudio = audioEntries.value.find((e) => e.checked);
      if (activeAudio) return { zoneId: 'audio', itemId: activeAudio.id };
      const activeSub = subtitleEntries.value.find((e) => e.checked);
      if (activeSub && props.player.tracks.subtitles.length > 0) return { zoneId: 'subtitles', itemId: activeSub.id };
    }
    if (openMenu.value === 'heights') {
      const active = heightEntries.value.find((e) => e.checked) ?? heightEntries.value[0];
      if (active) return { zoneId: 'heights', itemId: active.id };
    }
    return undefined;
  },
  onEdge(zoneId, _itemId, direction) {
    if (openMenu.value !== 'tracks') return undefined;
    const activeAudio = (audioEntries.value.find((e) => e.checked) ?? audioEntries.value[0])?.id;
    const activeSub = props.player.tracks.subtitles.length > 0 ? (subtitleEntries.value.find((e) => e.checked) ?? subtitleEntries.value[0])?.id : undefined;
    return tracksMenuEdge(zoneId, direction, activeAudio, activeSub);
  },
  onSelect(zoneId, itemId) {
    if (zoneId === 'audio') {
      const entry = audioEntries.value.find((e) => e.id === itemId);
      if (entry) props.player.pickAudio(entry.index);
      return true;
    }
    if (zoneId === 'subtitles') {
      const entry = subtitleEntries.value.find((e) => e.id === itemId);
      if (entry) props.player.pickSubtitle(entry.index);
      return true;
    }
    if (zoneId === 'heights') {
      heightEntries.value.find((e) => e.id === itemId)?.pick();
      return true;
    }
    return true;
  },
  onMediaKey: handleMediaKey,
  onBack() {
    const returnButton = openMenu.value === 'tracks' ? 'tracks' : 'heights';
    openMenu.value = 'none';
    scheduleHide();
    focusOnceShown({ zoneId: 'buttons', itemId: returnButton });
    return true;
  },
  onFocusChange(_zoneId, _itemId, el) {
    scrollTvElementIntoView(el, 'nearest', 'nearest');
  },
});

const overlayZones = computed<FocusZone[]>(() => {
  if (!props.overlay || endScreen.value) return [];
  const items: { id: string }[] = [{ id: 'back' }];
  if (props.player.screen === 'dropped') items.push({ id: 'retry' });
  return [{ id: 'overlay', orientation: 'horizontal', items }];
});

const overlayScope = useFocusScope({
  active: computed(() => props.overlay && !endScreen.value),
  zones: overlayZones,
  container: overlayContainer,
  initial: () => ({ zoneId: 'overlay', itemId: 'back' }),
  onSelect(_zoneId, itemId) {
    if (itemId === 'back') emit('leave');
    else if (itemId === 'retry') props.player.retry();
    return true;
  },
  onBack() {
    emit('leave');
    return true;
  },
});

function onHiddenKeyDown(event: KeyboardEvent) {
  const action = resolveHiddenPlayerKey(event, {
    keyHeld: $heldKeys.isHeld(event),
    controlsShown: controlsShown.value,
    skipLeads: skipLeads.value,
    loading: props.player.screen === 'loading',
    overlay: props.overlay,
    endScreen: Boolean(endScreen.value),
  });
  if (!action) return;
  event.preventDefault();
  if (action === 'seekBack') {
    if (seekRepeatGate.allow(event.key, event.repeat)) performSeek(-1, event.repeat);
    return;
  }
  if (action === 'seekForward') {
    if (seekRepeatGate.allow(event.key, event.repeat)) performSeek(1, event.repeat);
    return;
  }
  if (action === 'togglePlayAndShow') {
    props.player.togglePlay();
    showControls();
  } else if (action === 'showControls') showControls();
  else if (action === 'hideControls') hideControls();
  else if (action === 'skip') controlsScope.select(SKIP);
  else if (action === 'leave') emit('leave');
}

const releaseSeekKey = () => (seekHoldStart.value = undefined);

function onKeyUp(event: KeyboardEvent) {
  seekRepeatGate.reset(event.key);
  const key = classifyTvKey(event.key);
  if (key === 'left' || key === 'right' || key === 'rewind' || key === 'fastForward') releaseSeekKey();
}

onMounted(() => {
  window.addEventListener('keydown', onHiddenKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseSeekKey);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onHiddenKeyDown);
  window.removeEventListener('keyup', onKeyUp);
  window.removeEventListener('blur', releaseSeekKey);
  clearTimeout(hideTimer);
  clearTimeout(seekTimer);
});
</script>

<template>
  <div class="pointer-events-none fixed inset-0 z-20 [--mark-gap:0.25rem] [--mark-min:1rem]" data-tv-screen="player">
    <p
      v-if="player.subtitleLine && !overlay && !endScreen"
      class="absolute whitespace-pre-line text-center text-[length:var(--tv-text-row)] font-semibold text-white [text-shadow:0_2px_6px_rgb(0_0_0/0.95)] transition-[bottom]"
      :class="[controlsShown || seekHudShown ? 'bottom-[14rem]' : 'bottom-[var(--tv-safe-y)]', skip ? 'inset-x-[27rem]' : 'inset-x-[var(--tv-safe-x)]']"
    >
      {{ player.subtitleLine }}
    </p>

    <div
      v-if="loadingShown || switchLine"
      class="absolute inset-0 flex flex-col items-center justify-center gap-[1.5rem] bg-black/45 px-[var(--tv-safe-x)] text-center"
    >
      <UIcon name="i-lucide-loader-circle" class="size-[4rem] animate-spin text-white" />
      <p class="text-[length:var(--tv-text-row)] font-semibold text-white">{{ loadingShown ? title : switchLine }}</p>
    </div>

    <div v-else-if="buffering && !overlay && !endScreen" class="absolute inset-0 flex flex-col items-center justify-center gap-[1.25rem] bg-black/45">
      <UIcon name="i-lucide-loader-circle" class="size-[4rem] animate-spin text-white" />
      <p class="text-[length:var(--tv-text-body)] font-semibold text-white">Buffering…</p>
    </div>

    <PlayerSkipFade v-if="!skipCovered">
      <div v-if="skip" class="pointer-events-auto absolute right-[var(--tv-safe-x)] bottom-[16rem] z-10 flex">
        <button :ref="(el) => controlsScope.register('skip', 'skip', el)" type="button" class="tv-btn" @click="pressSkip">
          <UIcon name="i-lucide-skip-forward" class="size-[2rem]" />
          <span>{{ skip.label }}</span>
        </button>
      </div>
    </PlayerSkipFade>

    <PlayerTvEndScreen
      v-if="endScreen"
      :end="endScreen"
      :title="title"
      :work-title="workTitle"
      :watched="player.endedWatched"
      @back="emit('leave')"
      @cancel="end.cancel()"
      @play-next="end.playNext()"
      @touch="end.touched()"
    />

    <div
      v-else-if="overlay"
      ref="overlayContainer"
      class="pointer-events-auto absolute inset-0 grid place-items-center bg-black/75 px-[var(--tv-safe-x)] py-[var(--tv-safe-y)] text-center"
    >
      <div class="max-w-[54rem] space-y-[1.5rem]">
        <PlayerStatusCopy :screen="player.screen" :current-time="player.currentTime" tv />
        <div class="flex justify-center gap-[1.5rem] pt-[1rem]">
          <button :ref="(el) => overlayScope.register('overlay', 'back', el)" type="button" class="tv-btn" @click="emit('leave')">
            <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
            <span>Back</span>
          </button>
          <button
            v-if="player.screen === 'dropped'"
            :ref="(el) => overlayScope.register('overlay', 'retry', el)"
            type="button"
            class="tv-btn"
            @click="player.retry()"
          >
            <UIcon name="i-lucide-refresh-cw" class="size-[2rem]" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    </div>

    <div
      v-else-if="seekHudShown && !controlsShown && player.screen === 'playing'"
      class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-[var(--tv-safe-x)] pb-[var(--tv-safe-y)] pt-[5rem]"
    >
      <div class="flex items-center gap-[1.5rem] text-[length:var(--tv-text-min)] font-semibold text-white tabular-nums">
        <span>{{ clock(player.currentTime) }}</span>
        <div class="relative flex-1 py-[1rem]">
          <div class="relative h-[0.5rem] w-full rounded-full bg-white/30">
            <div class="h-full rounded-full bg-white" :style="{ width: `${scrubPercent}%` }" />
            <PlayerScrubMarks :marks="marks" class="absolute inset-0" />
          </div>
          <div
            class="absolute -top-[2.75rem] -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900/90 px-[0.875rem] py-[0.25rem] text-[length:var(--tv-text-min)] font-semibold text-white"
            :style="{ left: `${scrubPercent}%` }"
          >
            {{ formatSeekDelta(seekDelta) }}
          </div>
          <div
            class="absolute top-1/2 size-[1.75rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-lg"
            :style="{ left: `${scrubPercent}%` }"
          />
        </div>
        <span>−{{ clock(Math.max(0, player.duration - player.currentTime)) }}</span>
      </div>
    </div>

    <div v-else-if="controlsShown && player.screen === 'playing'" ref="container" class="pointer-events-auto absolute inset-0 flex flex-col justify-between">
      <div class="bg-gradient-to-b from-black/80 via-black/40 to-transparent px-[var(--tv-safe-x)] pb-[4rem] pt-[var(--tv-safe-y)]">
        <p class="truncate text-[length:var(--tv-text-player)] font-bold text-white">{{ title }}</p>
        <p v-if="context" class="truncate text-[length:var(--tv-text-min)] text-slate-300">{{ context }}</p>
      </div>

      <div class="relative bg-gradient-to-t from-black/85 via-black/55 to-transparent px-[var(--tv-safe-x)] pb-[var(--tv-safe-y)] pt-[6rem]">
        <div
          v-if="openMenu === 'tracks'"
          ref="menuContainer"
          role="menu"
          aria-label="Audio and subtitles"
          class="absolute bottom-[13rem] right-[var(--tv-safe-x)] z-30 flex gap-[2rem] rounded-2xl bg-slate-900/95 p-[2rem] shadow-2xl backdrop-blur-md"
        >
          <div v-if="audioEntries.length > 0" class="w-[26rem] space-y-[0.75rem]">
            <p class="px-[1.5rem] text-[length:var(--tv-text-min)] font-semibold text-slate-400">Audio</p>
            <div class="tv-no-scrollbar max-h-[26rem] space-y-[0.25rem] overflow-y-auto">
              <button
                v-for="entry in audioEntries"
                :key="entry.id"
                :ref="(el) => menuScope.register('audio', entry.id, el)"
                type="button"
                role="menuitemradio"
                :aria-checked="entry.checked"
                class="tv-menu-item justify-between"
                @click="player.pickAudio(entry.index)"
              >
                <span class="truncate">
                  {{ entry.label.name }}<span v-for="detail in entry.label.details" :key="detail" class="opacity-70"> · {{ detail }}</span>
                </span>
                <UIcon v-if="entry.checked" name="i-lucide-check" class="size-[2rem] shrink-0" />
              </button>
            </div>
          </div>

          <div v-if="player.tracks.subtitles.length > 0" class="w-[26rem] space-y-[0.75rem]">
            <p class="px-[1.5rem] text-[length:var(--tv-text-min)] font-semibold text-slate-400">Subtitles</p>
            <div class="tv-no-scrollbar max-h-[26rem] space-y-[0.25rem] overflow-y-auto">
              <button
                v-for="entry in subtitleEntries"
                :key="entry.id"
                :ref="(el) => menuScope.register('subtitles', entry.id, el)"
                type="button"
                role="menuitemradio"
                :aria-checked="entry.checked"
                class="tv-menu-item justify-between"
                @click="player.pickSubtitle(entry.index)"
              >
                <span class="truncate">
                  {{ entry.label.name }}<span v-for="detail in entry.label.details" :key="detail" class="opacity-70"> · {{ detail }}</span>
                </span>
                <UIcon v-if="entry.checked" name="i-lucide-check" class="size-[2rem] shrink-0" />
              </button>
            </div>
          </div>
        </div>

        <div
          v-if="openMenu === 'heights'"
          ref="menuContainer"
          role="menu"
          aria-label="Picture"
          class="absolute bottom-[13rem] right-[var(--tv-safe-x)] z-30 w-[22rem] space-y-[0.5rem] rounded-2xl bg-slate-900/95 p-[2rem] shadow-2xl backdrop-blur-md"
        >
          <div class="tv-no-scrollbar max-h-[26rem] space-y-[0.25rem] overflow-y-auto">
            <button
              v-for="entry in heightEntries"
              :key="entry.id"
              :ref="(el) => menuScope.register('heights', entry.id, el)"
              type="button"
              role="menuitemradio"
              :aria-checked="entry.checked"
              class="tv-menu-item justify-between"
              @click="entry.pick()"
            >
              <span>{{ entry.label }}</span>
              <UIcon v-if="entry.checked" name="i-lucide-check" class="size-[2rem] shrink-0" />
            </button>
          </div>
        </div>

        <div class="space-y-[1.75rem]">
          <div class="flex items-center gap-[1.5rem] text-[length:var(--tv-text-min)] font-semibold text-white tabular-nums">
            <span>{{ clock(player.currentTime) }}</span>
            <div
              :ref="(el) => controlsScope.register('scrub', 'scrub', el)"
              tabindex="0"
              role="slider"
              aria-label="Seek"
              :aria-valuemin="0"
              :aria-valuemax="Math.round(player.duration)"
              :aria-valuenow="Math.round(player.currentTime)"
              class="group relative flex-1 py-[1.25rem] outline-none"
            >
              <div
                class="relative w-full rounded-full bg-white/30 transition-[height] duration-[var(--tv-focus-duration)]"
                :class="controlsScope.focusedZoneId.value === 'scrub' ? 'h-[0.75rem]' : 'h-[0.375rem]'"
              >
                <div class="h-full rounded-full bg-white" :style="{ width: `${scrubPercent}%` }" />
                <PlayerScrubMarks :marks="marks" class="absolute inset-0" />
              </div>
              <div
                v-if="seekHudShown"
                class="absolute -top-[2.75rem] -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900/90 px-[0.875rem] py-[0.25rem] text-[length:var(--tv-text-min)] font-semibold text-white"
                :style="{ left: `${scrubPercent}%` }"
              >
                {{ formatSeekDelta(seekDelta) }}
              </div>
              <div
                class="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-lg transition-[width,height] duration-[var(--tv-focus-duration)]"
                :class="controlsScope.focusedZoneId.value === 'scrub' ? 'size-[2.5rem]' : 'size-[1.25rem]'"
                :style="{ left: `${scrubPercent}%` }"
              />
            </div>
            <span>−{{ clock(Math.max(0, player.duration - player.currentTime)) }}</span>
          </div>

          <div class="flex items-center gap-[1.25rem]">
            <button
              :ref="(el) => controlsScope.register('buttons', 'playPause', el)"
              type="button"
              class="tv-btn tv-btn-icon"
              :aria-label="player.paused ? 'Play' : 'Pause'"
              @click="player.togglePlay()"
            >
              <UIcon :name="player.paused ? 'i-lucide-play' : 'i-lucide-pause'" class="size-[2rem]" />
            </button>

            <span class="flex-1" />

            <button
              v-if="hasTracksMenu"
              :ref="(el) => controlsScope.register('buttons', 'tracks', el)"
              type="button"
              class="tv-btn"
              :data-lit="openMenu === 'tracks'"
              @click="openMenu = openMenu === 'tracks' ? 'none' : 'tracks'"
            >
              <UIcon name="i-lucide-message-square-text" class="size-[2rem]" />
              <span>Audio and subtitles</span>
            </button>

            <button
              v-if="hasHeightsMenu"
              :ref="(el) => controlsScope.register('buttons', 'heights', el)"
              type="button"
              class="tv-btn tabular-nums"
              :data-lit="openMenu === 'heights'"
              @click="openMenu = openMenu === 'heights' ? 'none' : 'heights'"
            >
              <span>{{ player.quality }}</span>
              <UIcon name="i-lucide-chevron-up" class="size-[2rem]" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
