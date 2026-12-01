<script setup lang="ts">
import type { PlayerWorkCard } from '@omnarr/contracts';

import { cardLine } from '~/lib/player';
import { titlePath } from '~/lib/viewerRoutes';
import { isPlayable } from '~/lib/viewerStates';

const props = defineProps<{ work: PlayerWorkCard; line?: string }>();
const waiting = computed(() => !isPlayable(props.work.state));
</script>

<template>
  <NuxtLink :to="titlePath(work.workId)" class="group flex min-w-0 flex-col gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-primary">
    <div class="relative">
      <Poster
        v-if="work.posterUrl"
        :src="work.posterUrl"
        :alt="work.title"
        size="fill"
        class="transition group-hover:ring-accented"
        :class="waiting && 'opacity-60'"
      />
      <div v-else class="grid aspect-[2/3] w-full place-items-center rounded-lg bg-elevated p-3 text-center ring ring-default">
        <span class="line-clamp-4 text-sm font-semibold text-muted">{{ work.title }}</span>
      </div>
      <span
        v-if="work.watch.watched"
        class="absolute right-2 top-2 grid size-7 place-items-center rounded-full bg-default/90 text-highlighted ring ring-default"
        role="img"
        aria-label="Watched"
      >
        <UIcon name="i-lucide-check" class="size-4" />
      </span>
      <span v-if="waiting" class="absolute bottom-2 left-2 max-w-[calc(100%-1rem)]">
        <PlayerStateBadge :state="work.state" :kind="work.kind" on-image />
      </span>
      <span v-else-if="work.watch.progress !== null" class="absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-lg bg-black/40" aria-hidden="true">
        <span class="block h-full bg-white" :style="{ width: `${work.watch.progress * 100}%` }" />
      </span>
    </div>
    <div class="min-w-0">
      <p class="truncate text-sm font-semibold text-highlighted group-hover:underline">{{ work.title }}</p>
      <p class="truncate text-xs text-muted tabular-nums">{{ line ?? cardLine(work) }}</p>
    </div>
  </NuxtLink>
</template>
