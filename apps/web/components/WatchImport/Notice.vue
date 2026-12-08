<script setup lang="ts">
import { WATCH_IMPORT_COPY, WATCH_IMPORT_PATH } from '~/lib/watchImport';

const { visible, hideForSession } = useWatchImportNotice();
</script>

<template>
  <UAlert
    v-if="visible"
    color="info"
    variant="subtle"
    icon="i-lucide-history"
    :title="WATCH_IMPORT_COPY.notice.title"
    :description="WATCH_IMPORT_COPY.notice.description"
    :actions="[
      { label: WATCH_IMPORT_COPY.notice.action, to: WATCH_IMPORT_PATH, color: 'neutral', variant: 'outline' },
      { label: WATCH_IMPORT_COPY.notice.dismiss, color: 'neutral', variant: 'link', onClick: hideForSession },
    ]"
    class="rounded-none"
  />
</template>
