<script setup lang="ts">
import type { PlayerWorkCard } from '@omnarr/contracts';

import { cardLine } from '~/lib/player';
import { isPlayable } from '~/lib/viewerStates';

const props = defineProps<{
  work: PlayerWorkCard;
  line?: string;
  fixedSize?: boolean;
  registerEl?: (el: Element | ComponentPublicInstance | null) => void;
}>();

const emit = defineEmits<{ select: [] }>();
const waiting = computed(() => !isPlayable(props.work.state));
</script>

<template>
  <button
    :ref="(el) => registerEl?.(el)"
    type="button"
    class="tv-card flex min-w-0 flex-col gap-[0.75rem] text-left"
    :class="fixedSize ? 'w-[15rem] shrink-0' : ''"
    @click="emit('select')"
  >
    <div class="tv-card-media relative overflow-hidden rounded-2xl bg-slate-900" :class="fixedSize ? 'h-[22.5rem] w-[15rem]' : 'aspect-[2/3] w-full'">
      <Poster v-if="work.posterUrl" :src="work.posterUrl" :alt="work.title" size="fill" :class="waiting && 'opacity-60'" />
      <div v-else class="grid size-full place-items-center bg-slate-800 p-[1rem] text-center">
        <span class="line-clamp-4 text-[length:var(--tv-text-min)] font-semibold text-slate-400">{{ work.title }}</span>
      </div>
      <span
        v-if="work.watch.watched"
        class="absolute right-[0.75rem] top-[0.75rem] grid size-[2.5rem] place-items-center rounded-full bg-slate-950/90 text-white"
        aria-label="Watched"
      >
        <UIcon name="i-lucide-check" class="size-[1.5rem]" />
      </span>
      <span v-if="waiting" class="absolute bottom-[0.75rem] left-[0.75rem]">
        <PlayerStateBadge :state="work.state" :kind="work.kind" on-image />
      </span>
      <span v-else-if="work.watch.progress !== null" class="absolute inset-x-0 bottom-0 h-[0.375rem] bg-black/50" aria-hidden="true">
        <span class="block h-full bg-white" :style="{ width: `${work.watch.progress * 100}%` }" />
      </span>
    </div>
    <div class="min-w-0 space-y-[0.25rem]">
      <p class="tv-card-title truncate text-[length:var(--tv-text-body)] font-semibold text-slate-300">{{ work.title }}</p>
      <p class="truncate text-[length:var(--tv-text-min)] text-slate-400 tabular-nums">{{ line ?? cardLine(work) }}</p>
    </div>
  </button>
</template>
