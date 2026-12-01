<script setup lang="ts">
import { VIEWER_LIBRARY } from '~/lib/viewerRoutes';

withDefaults(defineProps<{ title?: string; description?: string; back?: { label: string; to: string } }>(), {
  title: "This isn't in the library anymore.",
  description: 'It may come back later. Everything else is still here.',
  back: () => ({ label: 'Back to the library', to: VIEWER_LIBRARY }),
});
</script>

<template>
  <UEmpty icon="i-lucide-film" :title="title" :description="description" :actions="[{ label: back.label, icon: 'i-lucide-arrow-left', to: back.to }]" />
</template>
