<script setup lang="ts">
defineProps<{ iconOnly?: boolean }>();
</script>

<template>
  <span class="flex items-center gap-2 min-w-0">
    <span class="size-7 shrink-0 rounded-lg bg-inverted text-inverted grid place-items-center">
      <UIcon name="i-lucide-play" class="size-4" />
    </span>
    <span v-if="!iconOnly" class="font-semibold text-highlighted">omnarr</span>
  </span>
</template>
