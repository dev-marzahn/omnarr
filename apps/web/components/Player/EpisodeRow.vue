<script setup lang="ts">
import type { PlayerUnitRow } from '@omnarr/contracts';

import { playPath, progressOf, runtime, timeLeft } from '~/lib/player';

const props = defineProps<{ unit: PlayerUnitRow; workId: string }>();
const emit = defineEmits<{ askResume: [unit: PlayerUnitRow] }>();
const setWatched = useSetWatched();
const progress = computed(() => progressOf(props.unit.watch, props.unit.durationSeconds));
const left = computed(() => timeLeft(props.unit.watch, props.unit.durationSeconds));
const title = computed(() => props.unit.title ?? `Episode ${props.unit.episode ?? ''}`);
const menu = computed(() => [
  props.unit.watch.watched
    ? { label: 'Mark as unwatched', icon: 'i-lucide-circle', onSelect: () => setWatched(props.unit.unitId, false) }
    : { label: 'Mark as watched', icon: 'i-lucide-circle-check', onSelect: () => setWatched(props.unit.unitId, true) },
]);

function playFromStill(event: MouseEvent) {
  if (props.unit.watch.resumeSeconds === null) return;
  event.preventDefault();
  emit('askResume', props.unit);
}
</script>

<template>
  <li class="flex gap-3 py-3 sm:gap-4">
    <NuxtLink :to="playPath(unit.unitId, 0)" :aria-label="`Play ${title}`" class="relative w-32 shrink-0 sm:w-52" @click="playFromStill">
      <Poster :src="unit.stillUrl" alt="" kind="still" size="fill" />
      <span v-if="progress !== null" class="absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-lg bg-black/40" aria-hidden="true">
        <span class="block h-full bg-white" :style="{ width: `${progress * 100}%` }" />
      </span>
    </NuxtLink>
    <div class="min-w-0 flex-1">
      <NuxtLink :to="`/watch/${workId}/${unit.unitId}`" class="font-semibold text-highlighted hover:underline">
        <span class="font-normal text-muted">{{ unit.episode }}.</span> {{ title }}
      </NuxtLink>
      <p class="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-muted tabular-nums">
        <span v-if="unit.durationSeconds !== null">{{ runtime(unit.durationSeconds) }}</span>
        <span v-if="left">· {{ left }}</span>
        <span v-else-if="unit.watch.watched" class="inline-flex items-center gap-1"><UIcon name="i-lucide-circle-check" />Watched</span>
      </p>
      <p v-if="unit.overview" class="mt-1 hidden text-sm text-muted line-clamp-2 sm:block">{{ unit.overview }}</p>
    </div>
    <UDropdownMenu :items="menu" :content="{ align: 'end' }">
      <UButton icon="i-lucide-ellipsis-vertical" color="neutral" variant="ghost" :aria-label="`More for ${title}`" class="self-start" />
    </UDropdownMenu>
  </li>
</template>
