<script setup lang="ts">
import type { ScrubMark } from '~/lib/skip';

defineProps<{ marks: ScrubMark[] }>();

const styleOf = (mark: ScrubMark) => ({
  left: `min(${mark.from * 100}%, 100% - var(--mark-min))`,
  width: `max(${(mark.to - mark.from) * 100}%, var(--mark-min))`,
  borderLeftWidth: mark.opensLine ? '0' : 'var(--mark-gap)',
  borderRightWidth: mark.closesLine ? '0' : 'var(--mark-gap)',
});
</script>

<template>
  <div class="pointer-events-none overflow-hidden rounded-full" aria-hidden="true">
    <div v-for="mark in marks" :key="mark.name" class="absolute inset-y-0 border-black/80 bg-white/50 bg-clip-padding" :style="styleOf(mark)" />
  </div>
</template>
