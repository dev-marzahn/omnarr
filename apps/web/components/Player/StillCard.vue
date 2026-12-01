<script setup lang="ts">
import type { PlayerUnitCard } from '@omnarr/contracts';

import { progressOf, timeLeft } from '~/lib/player';
import { stillCardTarget, stillCardText } from '~/lib/viewerHome';
import { titlePath } from '~/lib/viewerRoutes';
import { isPlayable } from '~/lib/viewerStates';

const props = defineProps<{ card: PlayerUnitCard; partway?: boolean }>();
const setWatched = useSetWatched();
const playable = computed(() => isPlayable(props.card.state));
const text = computed(() => stillCardText(props.card));
const progress = computed(() => progressOf(props.card.watch, props.card.durationSeconds));
const left = computed(() => (props.partway ? timeLeft(props.card.watch, props.card.durationSeconds) : undefined));
const isMovie = computed(() => props.card.work.kind === 'movie');
const page = computed(() => titlePath(props.card.work.workId));
const menu = computed(() => [
  { label: isMovie.value ? 'Go to movie' : 'Go to series', icon: isMovie.value ? 'i-lucide-film' : 'i-lucide-tv', to: page.value },
  { label: 'Mark as watched', icon: 'i-lucide-circle-check', onSelect: () => setWatched(props.card.unitId, true) },
]);
</script>

<template>
  <div class="group flex min-w-0 flex-col gap-2">
    <NuxtLink
      :to="stillCardTarget(card)"
      :aria-label="playable ? `Play ${text.title}${text.line ? `, ${text.line}` : ''}` : text.title"
      class="relative block rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
    >
      <Poster :src="card.stillUrl ?? card.work.backdropUrl" alt="" kind="still" size="fill" :class="playable && card.stillUrl ? '' : 'opacity-60 grayscale'" />
      <span v-if="playable" class="absolute inset-0 grid place-items-center opacity-0 transition group-hover:opacity-100" aria-hidden="true">
        <span class="grid size-11 place-items-center rounded-full bg-black/60 text-white"><UIcon name="i-lucide-play" class="size-5" /></span>
      </span>
      <span v-else class="absolute bottom-2 left-2 max-w-[calc(100%-1rem)]">
        <PlayerStateBadge :state="card.state" :kind="card.work.kind" on-image />
      </span>
      <span v-if="progress !== null" class="absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-lg bg-black/40" aria-hidden="true">
        <span class="block h-full bg-white" :style="{ width: `${progress * 100}%` }" />
      </span>
    </NuxtLink>
    <div class="flex min-w-0 items-start gap-1">
      <NuxtLink :to="page" class="min-w-0 flex-1">
        <p class="truncate text-sm font-semibold text-highlighted hover:underline">{{ text.title }}</p>
        <p v-if="text.line" class="truncate text-xs text-muted">{{ text.line }}</p>
        <p v-if="left" class="truncate text-xs text-muted tabular-nums">{{ left }}</p>
      </NuxtLink>
      <UDropdownMenu v-if="partway" :items="menu" :content="{ align: 'end' }">
        <UButton icon="i-lucide-ellipsis-vertical" color="neutral" variant="ghost" size="sm" :aria-label="`More for ${text.title}`" class="-me-1.5" />
      </UDropdownMenu>
    </div>
  </div>
</template>
