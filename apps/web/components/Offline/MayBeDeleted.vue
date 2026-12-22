<script setup lang="ts">
import { inIphoneTab } from '~/lib/homeScreen';

const { keepsFiles } = useOffline();
</script>

<template>
  <UAlert
    v-if="inIphoneTab()"
    color="warning"
    variant="subtle"
    icon="i-lucide-triangle-alert"
    title="Your iPhone may delete these"
    description="It deletes them if you don't use omnarr here for seven days, and may delete them sooner if it runs low on space. To keep downloads, add omnarr to your Home Screen and download there."
  />
  <p v-else-if="!keepsFiles" class="flex gap-2 text-sm text-muted">
    <UIcon name="i-lucide-info" class="mt-0.5 size-4 shrink-0" />
    Your phone may delete these if it runs low on space.
  </p>
</template>
