<script setup lang="ts">
import type { ScrubMark } from '~/lib/skip';

defineProps<{ marks: ScrubMark[] }>();

const insetFromEdge = (share: number) => `var(--mark-inset, 0px) + ${share} * (100% - 2 * var(--mark-inset, 0px))`;

const styleOf = (mark: ScrubMark) => ({
  left: mark.opensLine ? '0' : `min(${insetFromEdge(mark.from)}, 100% - var(--mark-min))`,
  right: mark.closesLine ? '0' : `calc(${insetFromEdge(1 - mark.to)})`,
  minWidth: 'var(--mark-min)',
  borderLeftWidth: mark.opensLine ? '0' : 'var(--mark-gap)',
  borderRightWidth: mark.closesLine ? '0' : 'var(--mark-gap)',
});
</script>

<template>
  <div class="pointer-events-none overflow-hidden rounded-full" aria-hidden="true">
    <div v-for="mark in marks" :key="mark.name" class="absolute inset-y-0 border-black/80 bg-white/50 bg-clip-padding" :style="styleOf(mark)" />
  </div>
</template>
