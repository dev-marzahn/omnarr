<script setup lang="ts">
import type { ViewerDto, WatchImportRun } from '@omnarr/contracts';

import { formatImportedAt, groupUnmatchedByReason, isSameMappingRerun, stoppedTitle, WATCH_IMPORT_COPY } from '~/lib/watchImport';

const props = defineProps<{
  run: WatchImportRun;
  viewers: ViewerDto[];
}>();

const emit = defineEmits<{
  runAgain: [];
}>();

const viewerNames = computed(() => new Map(props.viewers.map((viewer) => [viewer.id, viewer.username])));
const nameOf = (viewerId: string) => viewerNames.value.get(viewerId) ?? WATCH_IMPORT_COPY.result.deletedViewer;

const importedLine = computed(() => formatImportedAt(props.run));
const sameMappingRerun = computed(() => isSameMappingRerun(props.run));
const unmatchedGroups = computed(() => groupUnmatchedByReason(props.run.unmatched));
const defaultAccordion = computed(() => unmatchedGroups.value[0]?.value);
</script>

<template>
  <UAlert
    v-if="run.state === 'failed'"
    color="error"
    variant="subtle"
    icon="i-lucide-octagon-alert"
    :title="stoppedTitle(run.error)"
    :description="WATCH_IMPORT_COPY.result.stoppedDescription"
    :actions="[{ label: WATCH_IMPORT_COPY.card.runAgain, color: 'neutral', variant: 'outline', onClick: () => emit('runAgain') }]"
  />

  <p v-else class="flex items-center gap-2 text-sm text-highlighted">
    <UIcon name="i-lucide-circle-check" class="size-4 shrink-0 text-success" />
    <span>{{ importedLine }}</span>
  </p>

  <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
    <UCard v-for="entry in run.viewers" :key="entry.viewerId">
      <div class="flex flex-col gap-3">
        <div class="flex items-center gap-2.5">
          <UAvatar :text="nameOf(entry.viewerId).slice(0, 1).toUpperCase()" size="sm" />
          <p class="truncate font-medium text-highlighted">{{ nameOf(entry.viewerId) }}</p>
        </div>
        <div class="grid grid-cols-3 gap-2">
          <div class="rounded-lg bg-elevated/60 p-2.5">
            <p class="text-lg font-semibold text-highlighted tabular-nums">{{ entry.resumeImported }}</p>
            <p class="text-xs text-muted">{{ WATCH_IMPORT_COPY.result.resumeLabel }}</p>
          </div>
          <div class="rounded-lg bg-elevated/60 p-2.5">
            <p class="text-lg font-semibold text-highlighted tabular-nums">{{ entry.watchedImported }}</p>
            <p class="text-xs text-muted">{{ WATCH_IMPORT_COPY.result.watchedLabel }}</p>
          </div>
          <div class="rounded-lg bg-elevated/60 p-2.5">
            <p class="text-lg font-semibold text-highlighted tabular-nums">{{ entry.keptOmnarr }}</p>
            <p class="text-xs text-muted">{{ WATCH_IMPORT_COPY.result.keptLabel }}</p>
          </div>
        </div>
      </div>
    </UCard>
  </div>

  <p v-if="sameMappingRerun" class="text-sm text-muted">{{ WATCH_IMPORT_COPY.result.sameMappingNote }}</p>

  <Section v-if="unmatchedGroups.length > 0" :title="WATCH_IMPORT_COPY.result.unmatchedTitle" :description="WATCH_IMPORT_COPY.result.unmatchedDescription">
    <UCard :ui="{ body: 'py-1 sm:py-1' }">
      <UAccordion :items="unmatchedGroups" :default-value="defaultAccordion">
        <template #default="{ item }">
          <div class="flex items-center gap-2">
            <span>{{ item.label }}</span>
            <UBadge color="neutral" variant="subtle" size="sm" :label="String(item.count)" class="tabular-nums" />
          </div>
        </template>
        <template #content="{ item }">
          <div class="space-y-2 pb-3 text-sm">
            <p class="text-muted">{{ item.hint }}</p>
            <ul class="space-y-1 text-highlighted">
              <li v-for="(line, idx) in item.lines" :key="`${item.value}-${idx}`">{{ line }}</li>
            </ul>
          </div>
        </template>
      </UAccordion>
    </UCard>
  </Section>
</template>
