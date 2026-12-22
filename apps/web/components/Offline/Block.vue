<script setup lang="ts">
import type { DownloadView, Leaving } from '~/lib/offlineLooks';
import { ON_THIS_PHONE } from '~/lib/viewerRoutes';

defineProps<{ view: DownloadView }>();
const emit = defineEmits<{ leave: []; retry: [] }>();

const LEAVE: Record<Leaving, string> = { cancel: 'Cancel', remove: 'Remove', clear: 'OK' };
</script>

<template>
  <div class="space-y-2 rounded-lg bg-elevated p-3 ring ring-default">
    <div class="flex items-center gap-2">
      <UIcon :name="view.icon" class="size-5 shrink-0" :class="view.failed ? 'text-error' : 'text-muted'" />
      <p class="min-w-0 flex-1 font-semibold text-highlighted tabular-nums">
        <span role="status">{{ view.words }}</span>
        <template v-if="view.percent !== undefined">{{ ` ${view.percent}%` }}</template>
      </p>
      <UButton :label="LEAVE[view.leaving]" color="neutral" variant="ghost" @click="emit('leave')" />
    </div>
    <UProgress v-if="view.bar" :model-value="view.bar.percent" size="xs" color="neutral" :aria-label="view.words" :class="view.bar.dimmed && 'opacity-50'" />
    <p class="text-sm text-muted tabular-nums">{{ view.line }}</p>
    <div v-if="view.canRetry" class="flex flex-wrap gap-2">
      <UButton label="Try again" color="neutral" @click="emit('retry')" />
      <UButton v-if="view.lacksSpace" :to="ON_THIS_PHONE" label="See what's on this phone" color="neutral" variant="outline" />
    </div>
  </div>
</template>
