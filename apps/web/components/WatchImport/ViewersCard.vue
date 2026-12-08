<script setup lang="ts">
import { WATCH_IMPORT_COPY, WATCH_IMPORT_MAPPING_PATH, WATCH_IMPORT_PATH, watchImportCardState } from '~/lib/watchImport';

const role = useRole();
const { status, refreshing, refreshNow } = useWatchImportStatus();
const card = computed(() => watchImportCardState(status.value, role.value));
const doneOpen = ref(false);
</script>

<template>
  <UCard v-if="card">
    <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="flex min-w-0 items-start gap-3">
        <UIcon name="i-lucide-history" class="mt-0.5 hidden size-5 shrink-0 text-muted sm:block" />
        <div class="min-w-0 space-y-1.5">
          <h2 class="text-sm font-semibold text-highlighted">{{ WATCH_IMPORT_COPY.card.title }}</h2>
          <p class="text-sm text-muted">{{ WATCH_IMPORT_COPY.card.description }}</p>

          <p v-if="card.kind === 'offer'" class="text-xs text-dimmed">{{ card.summary }}</p>
          <p v-else-if="card.kind === 'afterRun'" class="text-xs text-dimmed tabular-nums">{{ card.summary }}</p>
          <p v-else-if="card.kind === 'running'" class="flex items-center gap-1.5 text-xs text-dimmed tabular-nums">
            <UIcon name="i-lucide-loader-circle" class="size-3.5 shrink-0 animate-spin" />
            <span>{{ card.progressLine }}</span>
          </p>
          <template v-else-if="card.kind === 'unreadable'">
            <p v-if="card.lastRunLine" class="text-xs text-dimmed tabular-nums">{{ card.lastRunLine }}</p>
            <UAlert color="error" variant="subtle" icon="i-lucide-octagon-alert" :title="card.alertTitle" class="mt-2" />
          </template>
        </div>
      </div>

      <div class="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
        <UButton
          v-if="card.kind === 'offer'"
          color="primary"
          trailing-icon="i-lucide-arrow-right"
          :label="WATCH_IMPORT_COPY.card.start"
          :to="WATCH_IMPORT_PATH"
          class="w-full justify-center sm:w-auto"
        />

        <template v-else-if="card.kind === 'afterRun'">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-rotate-cw"
            :label="WATCH_IMPORT_COPY.card.runAgain"
            :to="WATCH_IMPORT_MAPPING_PATH"
            class="w-full justify-center sm:w-auto"
          />
          <UButton color="neutral" variant="ghost" :label="WATCH_IMPORT_COPY.card.done" class="w-full justify-center sm:w-auto" @click="doneOpen = true" />
        </template>

        <template v-else-if="card.kind === 'running'">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-rotate-cw"
            :label="WATCH_IMPORT_COPY.card.runAgain"
            disabled
            class="w-full justify-center sm:w-auto"
          />
          <UTooltip :text="WATCH_IMPORT_COPY.card.waitForFinish">
            <span class="inline-flex w-full sm:w-auto">
              <UButton color="neutral" variant="ghost" :label="WATCH_IMPORT_COPY.card.done" disabled class="w-full justify-center sm:w-auto" />
            </span>
          </UTooltip>
        </template>

        <template v-else-if="card.kind === 'unreadable'">
          <UButton
            color="neutral"
            variant="outline"
            :label="WATCH_IMPORT_COPY.card.tryAgain"
            :loading="refreshing"
            class="w-full justify-center sm:w-auto"
            @click="refreshNow()"
          />
          <UButton color="neutral" variant="ghost" :label="WATCH_IMPORT_COPY.card.done" class="w-full justify-center sm:w-auto" @click="doneOpen = true" />
        </template>
      </div>
    </div>
  </UCard>

  <WatchImportDoneModal v-model:open="doneOpen" />
</template>
