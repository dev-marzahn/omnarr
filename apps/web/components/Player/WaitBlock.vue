<script setup lang="ts">
import type { PlayerWorkState, WorkKind } from '@omnarr/contracts';

import { stateBadge, unitSentence } from '~/lib/viewerStates';

const props = defineProps<{ state: PlayerWorkState; kind: WorkKind; subject?: string }>();
const today = useToday();
const badge = computed(() => stateBadge(props.state, props.kind, today.value));
const text = computed(() => (props.subject ? unitSentence(props.subject, props.state, props.kind, today.value) : badge.value?.label));
</script>

<template>
  <div v-if="badge" class="tv-wait-block flex w-full items-center gap-3 rounded-lg bg-elevated px-4 py-3 text-sm text-highlighted" role="status">
    <UIcon :name="badge.icon" class="size-5 shrink-0" :class="badge.color === 'secondary' ? 'text-secondary' : 'text-muted'" />
    <span>{{ text }}</span>
  </div>
</template>
