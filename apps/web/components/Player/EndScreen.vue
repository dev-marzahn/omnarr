<script setup lang="ts">
import { episodeCode } from '~/lib/player';
import { COUNTDOWN_SECONDS, type EndScreen } from '~/lib/playOn';

const props = defineProps<{ end: EndScreen; title: string; workTitle: string; watched: boolean }>();
const emit = defineEmits<{ back: []; cancel: []; playNext: [] }>();

const next = computed(() => (props.end.name === 'countdown' || props.end.name === 'offer' ? props.end.unit : undefined));
const elapsed = computed(() => (props.end.name === 'countdown' ? (COUNTDOWN_SECONDS - props.end.secondsLeft) / COUNTDOWN_SECONDS : 0));
const outline = 'text-white ring-white/40 hover:bg-white/10';
const solid = 'bg-white text-black hover:bg-white/85';
</script>

<template>
  <div class="absolute inset-0 grid place-items-center bg-black/70 p-6 text-center">
    <div
      v-if="next"
      class="flex max-w-sm flex-col items-center gap-4 [@media(orientation:landscape)_and_(max-height:500px)]:max-w-2xl [@media(orientation:landscape)_and_(max-height:500px)]:flex-row"
    >
      <div class="w-72 shrink-0 sm:w-80">
        <Poster :src="next.stillUrl" kind="still" size="fill">
          <div v-if="end.name === 'countdown'" class="absolute inset-x-0 bottom-0 h-1 bg-white/25">
            <div class="h-full bg-white transition-[width] duration-1000 ease-linear" :style="{ width: `${elapsed * 100}%` }" />
          </div>
        </Poster>
      </div>
      <div class="space-y-1">
        <p v-if="end.name === 'offer' && end.stillWatching" class="pb-1 text-xl font-semibold">Still watching?</p>
        <p v-if="end.name === 'countdown'" class="text-sm text-white/80" aria-live="polite">Next episode in {{ end.secondsLeft }}</p>
        <p class="text-sm text-white/70">{{ episodeCode(next) }}</p>
        <p v-if="next.title" class="text-lg font-semibold">{{ next.title }}</p>
        <div class="flex justify-center gap-3 pt-3">
          <template v-if="end.name === 'countdown'">
            <UButton label="Cancel" color="neutral" variant="outline" :class="outline" @click="emit('cancel')" />
            <UButton icon="i-lucide-play" label="Play now" color="neutral" :class="solid" @click="emit('playNext')" />
          </template>
          <template v-else>
            <UButton icon="i-lucide-arrow-left" label="Back" color="neutral" variant="outline" :class="outline" @click="emit('back')" />
            <UButton icon="i-lucide-play" label="Play next episode" color="neutral" :class="solid" @click="emit('playNext')" />
          </template>
        </div>
      </div>
    </div>

    <div v-else class="flex max-w-sm flex-col items-center gap-3">
      <span v-if="end.name === 'waiting' || end.name === 'seriesDone'" class="grid size-12 place-items-center rounded-full bg-white/10">
        <UIcon :name="end.name === 'waiting' ? end.icon : 'i-lucide-party-popper'" class="size-6" />
      </span>
      <template v-if="end.name === 'seriesDone'">
        <p class="text-xl font-semibold">You've finished {{ workTitle }}.</p>
      </template>
      <template v-else-if="end.name === 'waiting'">
        <p class="text-sm text-white/70">{{ title }} is over.</p>
        <p class="text-xl font-semibold">{{ end.sentence }}</p>
      </template>
      <p v-if="watched" class="inline-flex items-center gap-1.5 text-sm text-white/80"><UIcon name="i-lucide-circle-check" />Marked as watched</p>
      <UButton icon="i-lucide-arrow-left" label="Back" color="neutral" :class="['mt-2', solid]" @click="emit('back')" />
    </div>
  </div>
</template>
