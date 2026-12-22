<script setup lang="ts">
import type { RowLine } from '~/lib/offlineLooks';

defineProps<{ line: RowLine }>();
</script>

<template>
  <p class="flex gap-1 text-sm tabular-nums" :class="line.tone === 'error' ? 'text-error' : 'text-muted'">
    <span class="flex h-lh shrink-0 items-center"><UIcon :name="line.icon" :class="line.spins && 'animate-spin'" /></span>
    <span>
      <span role="status">{{ line.words }}</span>
      <template v-if="line.percent !== undefined">{{ ` ${line.percent}%` }}</template>
    </span>
  </p>
</template>
