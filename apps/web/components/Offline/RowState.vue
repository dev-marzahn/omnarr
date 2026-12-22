<script setup lang="ts">
import type { RowLine } from '~/lib/offlineLooks';

defineProps<{ line: RowLine }>();

const TONES: Record<RowLine['tone'], string> = { default: 'text-default', muted: 'text-muted', error: 'text-error' };
</script>

<template>
  <p class="flex gap-1 text-sm tabular-nums" :class="TONES[line.tone]">
    <span class="flex h-lh shrink-0 items-center"><UIcon :name="line.icon" :class="line.spins && 'animate-spin'" /></span>
    <span>
      <span role="status">{{ line.words }}</span>
      <template v-if="line.percent !== undefined">{{ ` ${line.percent}%` }}</template>
    </span>
  </p>
</template>
