<script setup lang="ts">
import type { ViewerDto, WatchImportRun, WatchImportUserRow } from '@omnarr/contracts';

import {
  formatProgress,
  formatUserCounts,
  type MappingPickerChoice,
  mappingPickerGroups,
  mappingSummary,
  mergedNotesByUser,
  progressPercent,
  selectedPickerChoice,
  userHasItems,
  WATCH_IMPORT_COPY,
} from '~/lib/watchImport';

const props = defineProps<{
  users: WatchImportUserRow[];
  viewers: ViewerDto[];
  running?: WatchImportRun;
  starting: boolean;
}>();

const emit = defineEmits<{
  pick: [jellyfinUserId: string, viewerId: string | null];
  start: [];
}>();

const newViewerFor = ref<{ userId: string; username: string } | null>(null);
const modalOpen = computed({
  get: () => newViewerFor.value !== null,
  set: (value: boolean) => {
    if (!value) newViewerFor.value = null;
  },
});

const pickerItems = computed<MappingPickerChoice[][]>(() => mappingPickerGroups(props.viewers));
const mergedNotes = computed(() => mergedNotesByUser(props.users));
const summary = computed(() => mappingSummary(props.users, props.viewers));
const progressText = computed(() => (props.running ? formatProgress(props.running.processed, props.running.total) : ''));
const progressValue = computed(() => (props.running ? progressPercent(props.running.processed, props.running.total) : null));

function onSelect(user: WatchImportUserRow, choice: MappingPickerChoice) {
  switch (choice.kind) {
    case 'newViewer':
      newViewerFor.value = { userId: user.id, username: user.username };
      return;
    case 'dontImport':
      emit('pick', user.id, null);
      return;
    case 'viewer':
      emit('pick', user.id, choice.viewerId);
      return;
  }
}

function onViewerCreated(viewer: ViewerDto) {
  const pending = newViewerFor.value;
  newViewerFor.value = null;
  if (!pending) return;
  emit('pick', pending.userId, viewer.id);
}
</script>

<template>
  <UCard :ui="{ body: 'p-0 sm:p-0' }">
    <ul class="divide-y divide-default">
      <li v-for="user in users" :key="user.id" class="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex min-w-0 items-start gap-3">
          <UAvatar :text="user.username.slice(0, 1).toUpperCase()" size="md" class="shrink-0" />
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <p class="truncate font-medium text-highlighted">{{ user.username }}</p>
              <UBadge
                v-if="user.usingSuggestion && user.mappedViewerId === user.suggestedViewerId && userHasItems(user)"
                color="neutral"
                variant="subtle"
                size="sm"
                :label="WATCH_IMPORT_COPY.mapping.suggested"
              />
            </div>
            <p class="text-sm text-muted tabular-nums">{{ formatUserCounts(user) }}</p>
            <p v-if="mergedNotes[user.id]" class="flex items-center gap-1 text-xs text-muted">
              <UIcon name="i-lucide-merge" class="size-3.5 shrink-0" />
              <span>{{ mergedNotes[user.id] }}</span>
            </p>
          </div>
        </div>

        <USelectMenu
          v-if="userHasItems(user)"
          :model-value="selectedPickerChoice(user.mappedViewerId, viewers)"
          :items="pickerItems"
          :search-input="false"
          :disabled="Boolean(running)"
          :aria-label="`Viewer for ${user.username}`"
          class="w-full sm:w-52 sm:shrink-0"
          :ui="user.mappedViewerId === null ? { value: 'text-muted' } : undefined"
          @update:model-value="(choice) => onSelect(user, choice)"
        />
      </li>
    </ul>
  </UCard>

  <UCard v-if="running">
    <div class="flex flex-col gap-3">
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2 font-medium text-highlighted">
          <UIcon name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin text-primary" />
          <span>{{ WATCH_IMPORT_COPY.running.title }}</span>
        </div>
        <span v-if="progressText" class="text-sm text-muted tabular-nums">{{ progressText }}</span>
      </div>
      <UProgress :model-value="progressValue" :get-value-label="() => WATCH_IMPORT_COPY.running.title" />
      <p class="text-sm text-muted">{{ WATCH_IMPORT_COPY.running.description }}</p>
    </div>
  </UCard>

  <Section v-else :title="WATCH_IMPORT_COPY.mapping.summaryTitle" :description="WATCH_IMPORT_COPY.mapping.summaryDescription">
    <UCard :ui="{ body: 'p-0 sm:p-0' }">
      <ul class="divide-y divide-default text-sm">
        <li v-for="item in summary.receiving" :key="item.viewerId" class="px-4 py-2.5 text-highlighted tabular-nums">
          {{ item.line }}
        </li>
        <li v-for="item in summary.skipped" :key="item.userId" class="px-4 py-2.5 text-muted">
          {{ item.username }} · {{ WATCH_IMPORT_COPY.mapping.notImported }}
        </li>
      </ul>
    </UCard>

    <div class="flex flex-col gap-3">
      <p class="flex items-center gap-1.5 text-xs text-muted">
        <UIcon name="i-lucide-info" class="size-3.5 shrink-0" />
        <span>{{ WATCH_IMPORT_COPY.mapping.noUndo }}</span>
      </p>
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
        <p v-if="!summary.canImport" class="text-sm text-muted">{{ WATCH_IMPORT_COPY.mapping.pickAtLeastOne }}</p>
        <UButton
          color="primary"
          icon="i-lucide-download"
          :label="WATCH_IMPORT_COPY.mapping.importAction"
          :disabled="!summary.canImport"
          :loading="starting"
          class="w-full justify-center sm:w-auto"
          @click="emit('start')"
        />
      </div>
    </div>
  </Section>

  <ViewersFormModal v-if="newViewerFor" v-model:open="modalOpen" :target="{ kind: 'add', initialUsername: newViewerFor.username }" @created="onViewerCreated" />
</template>
