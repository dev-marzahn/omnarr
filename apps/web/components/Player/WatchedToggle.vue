<script setup lang="ts">
import type { Id } from '@omnarr/backend/dataModel';

const props = defineProps<{ unitId: Id<'units'>; watched: boolean }>();
const setWatched = useSetWatched();
const saving = ref(false);

async function toggle() {
  saving.value = true;
  await setWatched(props.unitId, !props.watched);
  saving.value = false;
}
</script>

<template>
  <UButton
    :icon="watched ? 'i-lucide-circle-check' : 'i-lucide-circle'"
    :label="watched ? 'Watched' : 'Mark as watched'"
    :variant="watched ? 'subtle' : 'ghost'"
    color="neutral"
    :aria-pressed="watched"
    :loading="saving"
    @click="toggle"
  />
</template>
