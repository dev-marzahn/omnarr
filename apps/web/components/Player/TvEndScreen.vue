<script setup lang="ts">
import type { FocusZone } from '~/lib/focus';
import { episodeCode } from '~/lib/player';
import { COUNTDOWN_SECONDS, type EndScreen } from '~/lib/playOn';

const props = defineProps<{
  end: EndScreen;
  title: string;
  workTitle: string;
  watched: boolean;
}>();

const emit = defineEmits<{
  back: [];
  cancel: [];
  playNext: [];
  touch: [];
}>();

const container = ref<HTMLElement | null>(null);
const next = computed(() => (props.end.name === 'countdown' || props.end.name === 'offer' ? props.end.unit : undefined));
const elapsed = computed(() => (props.end.name === 'countdown' ? (COUNTDOWN_SECONDS - props.end.secondsLeft) / COUNTDOWN_SECONDS : 0));

const zones = computed<FocusZone[]>(() => {
  if (props.end.name === 'countdown') {
    return [{ id: 'end', orientation: 'horizontal', items: [{ id: 'playNow' }, { id: 'cancel' }] }];
  }
  if (props.end.name === 'offer') {
    return [{ id: 'end', orientation: 'horizontal', items: [{ id: 'playNext' }, { id: 'back' }] }];
  }
  return [{ id: 'end', orientation: 'horizontal', items: [{ id: 'back' }] }];
});

const scope = useFocusScope({
  active: true,
  zones,
  container,
  initial: () => {
    const first = zones.value[0]?.items[0];
    return first ? { zoneId: 'end', itemId: first.id } : undefined;
  },
  onAnyKey() {
    emit('touch');
  },
  onSelect(_zoneId, itemId) {
    emit('touch');
    if (itemId === 'playNow' || itemId === 'playNext') emit('playNext');
    else if (itemId === 'cancel') emit('cancel');
    else if (itemId === 'back') emit('back');
    return true;
  },
  onMediaKey(key) {
    emit('touch');
    if ((key === 'playPause' || key === 'play') && next.value) {
      emit('playNext');
      return true;
    }
    return false;
  },
  onBack() {
    emit('touch');
    if (props.end.name === 'countdown') emit('cancel');
    else emit('back');
    return true;
  },
});

watch(
  () => props.end.name,
  () => {
    const first = zones.value[0]?.items[0];
    if (first) void nextTick(() => scope.focusTarget({ zoneId: 'end', itemId: first.id }));
  },
);
</script>

<template>
  <div ref="container" class="absolute inset-0 z-30 grid place-items-center bg-black/75 px-[var(--tv-safe-x)] py-[var(--tv-safe-y)]" data-tv-screen="end">
    <div v-if="next" class="flex items-center gap-[4rem]">
      <div class="relative h-[25.3125rem] w-[45rem] shrink-0 overflow-hidden rounded-2xl bg-slate-900 shadow-2xl">
        <Poster :src="next.stillUrl" kind="still" size="fill" />
        <div v-if="end.name === 'countdown'" class="absolute inset-x-0 bottom-0 h-[0.5rem] bg-white/25">
          <div class="h-full bg-white transition-[width] duration-1000 ease-linear" :style="{ width: `${elapsed * 100}%` }" />
        </div>
      </div>

      <div class="max-w-[46rem] space-y-[1.25rem]">
        <template v-if="end.name === 'offer' && end.stillWatching">
          <h2 class="text-[length:var(--tv-text-dialog)] font-bold text-white">Still watching?</h2>
          <p class="text-[length:var(--tv-text-body)] text-slate-300">Next: {{ episodeCode(next) }}{{ next.title ? ` · ${next.title}` : '' }}</p>
        </template>
        <template v-else>
          <p v-if="end.name === 'countdown'" class="text-[length:var(--tv-text-body)] text-slate-300" aria-live="polite">
            Next episode in {{ end.secondsLeft }}
          </p>
          <p class="text-[length:var(--tv-text-min)] font-semibold text-slate-400">{{ episodeCode(next) }}</p>
          <h2 v-if="next.title" class="text-[length:var(--tv-text-dialog)] font-bold leading-tight text-white">{{ next.title }}</h2>
        </template>

        <div class="flex items-center gap-[1.5rem] pt-[1rem]">
          <template v-if="end.name === 'countdown'">
            <button :ref="(el) => scope.register('end', 'playNow', el)" type="button" class="tv-btn" @click="emit('playNext')">
              <UIcon name="i-lucide-play" class="size-[2rem]" />
              <span>Play now</span>
            </button>
            <button :ref="(el) => scope.register('end', 'cancel', el)" type="button" class="tv-btn" @click="emit('cancel')">Cancel</button>
          </template>
          <template v-else>
            <button :ref="(el) => scope.register('end', 'playNext', el)" type="button" class="tv-btn" @click="emit('playNext')">
              <UIcon name="i-lucide-play" class="size-[2rem]" />
              <span>Play next episode</span>
            </button>
            <button :ref="(el) => scope.register('end', 'back', el)" type="button" class="tv-btn" @click="emit('back')">
              <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
              <span>Back</span>
            </button>
          </template>
        </div>
      </div>
    </div>

    <div v-else class="flex max-w-[56rem] flex-col items-center gap-[1.75rem] text-center">
      <span v-if="end.name === 'waiting' || end.name === 'seriesDone'" class="grid size-[5rem] place-items-center rounded-full bg-white/10">
        <UIcon :name="end.name === 'waiting' ? end.icon : 'i-lucide-party-popper'" class="size-[2.5rem] text-white" />
      </span>
      <h2 v-if="end.name === 'seriesDone'" class="text-[length:var(--tv-text-dialog)] font-bold text-white">You've finished {{ workTitle }}.</h2>
      <template v-else-if="end.name === 'waiting'">
        <p class="text-[length:var(--tv-text-body)] text-slate-400">{{ title }} is over.</p>
        <h2 class="text-[length:var(--tv-text-dialog)] font-bold text-white">{{ end.sentence }}</h2>
      </template>
      <p v-if="watched" class="inline-flex items-center gap-[0.75rem] text-[length:var(--tv-text-min)] text-slate-300">
        <UIcon name="i-lucide-circle-check" class="size-[1.75rem]" />
        <span>Marked as watched</span>
      </p>
      <button :ref="(el) => scope.register('end', 'back', el)" type="button" class="tv-btn mt-[1rem]" @click="emit('back')">
        <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
        <span>Back</span>
      </button>
    </div>
  </div>
</template>
