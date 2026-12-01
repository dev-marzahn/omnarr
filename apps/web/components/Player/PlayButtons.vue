<script setup lang="ts">
import type { PlayableSources, UnitWatch } from '@omnarr/contracts';

import { playActions, playPath, progressOf, timeLeft } from '~/lib/player';
import { decodesHere } from '~/lib/playerDevice';
import { preparingHere } from '~/lib/playerFormats';

const props = defineProps<{ unitId: string; watch: UnitWatch; durationSeconds: number | null; playable: PlayableSources; code?: string }>();
const actions = computed(() => playActions(props.watch, props.code));
const progress = computed(() => progressOf(props.watch, props.durationSeconds));
const left = computed(() => [props.code, timeLeft(props.watch, props.durationSeconds)].filter((part) => part !== undefined).join(' · '));
const preparing = computed(() => preparingHere(props.playable, decodesHere));
</script>

<template>
  <div class="max-w-md space-y-3 pt-2">
    <div v-if="preparing" class="flex items-start gap-3 rounded-lg bg-elevated p-4 ring ring-default" role="status">
      <UIcon name="i-lucide-hourglass" class="mt-0.5 size-5 shrink-0 text-muted" />
      <div>
        <p class="font-semibold text-highlighted">Preparing for this device</p>
        <p class="text-sm text-muted">Play shows up here by itself once it's ready.</p>
      </div>
    </div>
    <div v-else class="grid grid-cols-2 gap-3 sm:flex">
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
      <UProgress :model-value="progress * 100" size="xs" color="neutral" class="flex-1" :aria-label="left" />
      <span class="shrink-0 tabular-nums">{{ left }}</span>
    </div>
  </div>
</template>
