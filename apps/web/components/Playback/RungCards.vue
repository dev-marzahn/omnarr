<script setup lang="ts">
import type { RungHeight } from '@omnarr/contracts';

import { rungItems, UNIVERSAL_LADDER } from '~/lib/playback';

const props = defineProps<{ cap: number | null }>();
const rungs = defineModel<RungHeight[]>({ required: true });
const items = computed(() => rungItems(props.cap));
</script>

<template>
  <div class="space-y-2">
    <UCheckboxGroup v-model="rungs" variant="card" :items="items" :aria-label="UNIVERSAL_LADDER.title" />
    <p v-if="!rungs.length" class="flex items-start gap-2 text-xs text-muted">
      <UIcon name="i-lucide-info" class="shrink-0 mt-0.5" />{{ UNIVERSAL_LADDER.noneTicked }}
    </p>
  </div>
</template>
