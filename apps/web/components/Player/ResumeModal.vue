<script setup lang="ts">
import type { PlayerUnitRow } from '@omnarr/contracts';

import { clock, playPath, runtime } from '~/lib/player';

const props = defineProps<{ unit?: PlayerUnitRow }>();
const open = defineModel<boolean>('open', { default: false });
const resumeAt = computed(() => props.unit?.watch.resumeSeconds ?? 0);
const of = computed(() => (props.unit?.durationSeconds ? ` of ${runtime(props.unit.durationSeconds)}` : ''));
</script>

<template>
  <UModal v-model:open="open" :title="unit?.title ?? 'Resume'" :description="`You stopped at ${clock(resumeAt)}${of}.`">
    <template v-if="unit" #footer>
      <div class="flex w-full flex-col gap-2 sm:flex-row-reverse">
        <UButton :to="playPath(unit.unitId, resumeAt)" icon="i-lucide-play" :label="`Resume from ${clock(resumeAt)}`" color="neutral" class="justify-center" />
        <UButton :to="playPath(unit.unitId, 0)" icon="i-lucide-rotate-ccw" label="Start over" color="neutral" variant="outline" class="justify-center" />
      </div>
    </template>
  </UModal>
</template>
