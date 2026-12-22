<script setup lang="ts">
import { type Height, heightMenu, type QualityChoice } from '~/lib/playerHeights';

const props = defineProps<{ heights: Height[]; choice: QualityChoice; quality: string; portal: HTMLElement | true }>();
const emit = defineEmits<{ choose: [choice: QualityChoice] }>();
const open = defineModel<boolean>('open', { required: true });
onBeforeUnmount(() => (open.value = false));

const items = computed(() => heightMenu(props.heights, props.choice, (next) => emit('choose', next)));
</script>

<template>
  <UDropdownMenu v-model:open="open" :items="items" :content="{ side: 'top', align: 'end' }" :portal="portal" :ui="{ content: 'dark', item: 'py-2 text-base' }">
    <UButton :label="quality" trailing-icon="i-lucide-chevron-up" color="neutral" variant="link" class="text-white tabular-nums" />
  </UDropdownMenu>
</template>
