<script setup lang="ts">
import type { UnitWatch } from '@omnarr/contracts';

import { playActions, playPath, progressOf, timeLeft } from '~/lib/player';

const props = defineProps<{ unitId: string; watch: UnitWatch; durationSeconds: number | null; code?: string }>();
const actions = computed(() => playActions(props.watch, props.code));
const progress = computed(() => progressOf(props.watch, props.durationSeconds));
const left = computed(() => [props.code, timeLeft(props.watch, props.durationSeconds)].filter((part) => part !== undefined).join(' · '));
</script>

<template>
  <div class="max-w-md space-y-3 pt-2">
    <div class="grid grid-cols-2 gap-3 sm:flex">
      <UButton
        :to="playPath(unitId, actions.main.at)"
        :icon="actions.main.icon"
        :label="actions.main.label"
        size="lg"
        color="neutral"
        :class="actions.startOver ? 'justify-center' : 'col-span-2 justify-center sm:px-8'"
      />
      <UButton
        v-if="actions.startOver"
        :to="playPath(unitId, actions.startOver.at)"
        :icon="actions.startOver.icon"
        :label="actions.startOver.label"
        size="lg"
        color="neutral"
        variant="outline"
        class="justify-center"
      />
    </div>
    <div v-if="progress !== null" class="flex items-center gap-3 text-sm text-muted">
      <UProgress :model-value="progress * 100" size="xs" color="neutral" class="flex-1" :get-value-label="() => left" />
      <span class="shrink-0 tabular-nums">{{ left }}</span>
    </div>
  </div>
</template>
