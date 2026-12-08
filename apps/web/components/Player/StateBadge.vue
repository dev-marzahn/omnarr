<script setup lang="ts">
import type { PlayerWorkState, WorkKind } from '@omnarr/contracts';

import { stateBadge } from '~/lib/viewerStates';

const props = defineProps<{ state: PlayerWorkState; kind: WorkKind; onImage?: boolean }>();
const today = useToday();
const badge = computed(() => stateBadge(props.state, props.kind, today.value));
</script>

<template>
  <UBadge
    v-if="badge"
    :icon="badge.icon"
    :label="badge.label"
    :color="badge.color"
    :variant="onImage ? 'solid' : 'subtle'"
    class="tv-state-badge"
    :class="onImage ? 'max-w-full' : 'h-auto whitespace-normal text-left'"
    :ui="{ label: onImage ? 'truncate' : 'whitespace-normal' }"
  />
</template>
