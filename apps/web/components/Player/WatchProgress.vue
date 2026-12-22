<script setup lang="ts">
defineProps<{ progress: number | null }>();
</script>

<template>
  <span v-if="progress !== null" class="absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-lg bg-black/40" aria-hidden="true">
    <span class="block h-full bg-white" :style="{ width: `${progress * 100}%` }" />
  </span>
</template>
