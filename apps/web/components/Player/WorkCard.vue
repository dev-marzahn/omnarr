<script setup lang="ts">
import type { PlayerWorkCard } from '@omnarr/contracts';

import { cardLine } from '~/lib/player';

defineProps<{ work: PlayerWorkCard }>();
</script>

<template>
  <NuxtLink :to="`/watch/${work.workId}`" class="group flex min-w-0 flex-col gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-primary">
    <Poster :src="work.posterUrl" :alt="work.title" size="fill" class="transition group-hover:ring-accented">
      <span
        v-if="work.watch.watched"
        class="absolute right-2 top-2 grid size-7 place-items-center rounded-full bg-default/90 text-highlighted ring ring-default"
        role="img"
        aria-label="Watched"
      >
        <UIcon name="i-lucide-check" class="size-4" />
      </span>
      <span v-if="work.watch.progress !== null" class="absolute inset-x-0 bottom-0 h-1 bg-black/40" aria-hidden="true">
        <span class="block h-full bg-white" :style="{ width: `${work.watch.progress * 100}%` }" />
      </span>
    </Poster>
    <div class="min-w-0">
      <p class="truncate text-sm font-semibold text-highlighted group-hover:underline">{{ work.title }}</p>
      <p class="truncate text-xs text-muted tabular-nums">{{ cardLine(work) }}</p>
    </div>
  </NuxtLink>
</template>
