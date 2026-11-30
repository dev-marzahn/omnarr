<script setup lang="ts">
import type { TabItem } from './ResponsiveTabs.vue';

defineProps<{ items: TabItem[] }>();
const model = defineModel<string>();
</script>

<template>
  <ResponsiveTabs v-model="model" :items="items" variant="pill" select-icon="i-lucide-filter" />
</template>
