<script setup lang="ts">
import type { PlayAudio, PlaySubtitle } from '@omnarr/contracts';

import { audioLabel, subtitleLabel, type TrackLabel, type TrackPicks } from '~/lib/playerTracks';

const props = defineProps<{ audio: PlayAudio[]; subtitles: PlaySubtitle[]; picks: TrackPicks; portal: HTMLElement | true }>();
const emit = defineEmits<{ pickAudio: [index: number]; pickSubtitle: [index: number | null] }>();
const open = defineModel<boolean>('open', { required: true });
onBeforeUnmount(() => (open.value = false));

type Entry = { key: string; label: TrackLabel; checked: boolean; pick: () => void };

const audioEntries = computed<Entry[]>(() =>
  props.audio.map((track, index) => ({
    key: `audio-${index}`,
    label: audioLabel(track),
    checked: props.picks.audio === index,
    pick: () => emit('pickAudio', index),
  })),
);

const subtitleEntries = computed<Entry[]>(() => [
  { key: 'subtitle-off', label: { name: 'Off', details: [] }, checked: props.picks.subtitle === null, pick: () => emit('pickSubtitle', null) },
  ...props.subtitles.map((track, index) => ({
    key: `subtitle-${index}`,
    label: subtitleLabel(track),
    checked: props.picks.subtitle === index,
    pick: () => emit('pickSubtitle', index),
  })),
]);

const sections = computed(() => [
  ...(audioEntries.value.length > 0 ? [{ title: 'Audio', entries: audioEntries.value }] : []),
  ...(props.subtitles.length > 0 ? [{ title: 'Subtitles', entries: subtitleEntries.value }] : []),
]);
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: 'top', align: 'end' }" :portal="portal" :ui="{ content: 'dark' }">
    <UButton icon="i-lucide-message-square-text" aria-label="Audio and subtitles" color="neutral" variant="link" class="text-white" />
    <template #content>
      <div
        role="menu"
        aria-label="Audio and subtitles"
        class="grid max-h-[70dvh] w-[calc(100vw-2rem)] gap-2 overflow-y-auto p-2 sm:w-auto"
        :class="sections.length > 1 ? 'sm:grid-cols-[minmax(0,15rem)_minmax(0,15rem)]' : 'sm:w-60'"
      >
        <div v-for="section in sections" :key="section.title" role="group" :aria-label="section.title">
          <p class="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-muted">{{ section.title }}</p>
          <button
            v-for="entry in section.entries"
            :key="entry.key"
            type="button"
            role="menuitemradio"
            :aria-checked="entry.checked"
            class="flex w-full items-center gap-2 rounded-md px-2 py-2.5 text-left text-base hover:bg-elevated/60 focus-visible:bg-elevated/60 focus-visible:outline-none sm:py-2 sm:text-sm"
            :class="entry.checked ? 'bg-elevated' : ''"
            @click="entry.pick()"
          >
            <span class="min-w-0 flex-1 truncate">
              {{ entry.label.name }}<span v-for="detail in entry.label.details" :key="detail" class="text-muted"> · {{ detail }}</span>
            </span>
            <UIcon v-if="entry.checked" name="i-lucide-check" class="size-5 shrink-0" />
          </button>
        </div>
      </div>
    </template>
  </UPopover>
</template>
