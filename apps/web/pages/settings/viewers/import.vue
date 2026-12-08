<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui';
import { api } from '@omnarr/backend/api';

import type { HeaderAction } from '~/components/PageHeader.vue';
import { effectiveMapping, startErrorText, VIEWERS_PATH, WATCH_IMPORT_COPY, WATCH_IMPORT_PATH, watchImportPageState } from '~/lib/watchImport';

const route = useRoute();
const router = useRouter();
const toast = useToast();

const { status, error: statusError, isLoading: statusLoading, refreshing, refreshNow } = useWatchImportStatus();
const { inspectError, inspectTimedOut, onRunAgain, retry } = useWatchImportInspect(status, refreshNow, { onOpen: true });
const { data: usersData, error: usersError, isLoading: usersLoading } = useQuery(api.api.watchImport.users, {});
const saveMapping = useMutation(api.api.watchImport.saveMapping);
const startImport = useMutation(api.api.watchImport.start);

const editingMapping = ref(route.query.step === 'mapping');
const starting = ref(false);
const doneOpen = ref(false);

const loadError = computed(() => statusError.value ?? usersError.value);

const page = computed(() =>
  watchImportPageState({
    statusLoading: statusLoading.value,
    usersLoading: usersLoading.value,
    status: status.value,
    users: usersData.value,
    editingMapping: editingMapping.value,
    inspectError: inspectError.value,
    inspectTimedOut: inspectTimedOut.value,
  }),
);

const headerActions = computed<HeaderAction[]>(() =>
  page.value.header.showRunAgain ? [{ label: WATCH_IMPORT_COPY.card.runAgain, icon: 'i-lucide-rotate-cw', onClick: openMapping }] : [],
);

const headerMenu = computed<DropdownMenuItem[]>(() =>
  page.value.header.showDoneMenu ? [{ label: WATCH_IMPORT_COPY.card.done, icon: 'i-lucide-circle-check-big', onSelect: () => (doneOpen.value = true) }] : [],
);

function openMapping() {
  editingMapping.value = true;
  onRunAgain();
}

async function onPick(jellyfinUserId: string, viewerId: string | null) {
  try {
    await saveMapping({ mapping: { [jellyfinUserId]: viewerId } });
  } catch {
    toast.add({ title: WATCH_IMPORT_COPY.errors.saveFailed, color: 'error', icon: 'i-lucide-triangle-alert' });
  }
}

async function onStart() {
  if (page.value.kind !== 'mapping' || page.value.run) return;
  starting.value = true;
  try {
    const result = await startImport({ mapping: effectiveMapping(page.value.users) });
    if ('error' in result) {
      toast.add({ title: startErrorText(result.error), color: 'warning', icon: 'i-lucide-triangle-alert' });
      if (result.error === 'dismissed') await navigateTo(VIEWERS_PATH, { replace: true });
      return;
    }
    editingMapping.value = false;
    if (route.query.step !== undefined) await router.replace(WATCH_IMPORT_PATH);
  } catch {
    toast.add({ title: WATCH_IMPORT_COPY.errors.startFailed, color: 'error', icon: 'i-lucide-triangle-alert' });
  } finally {
    starting.value = false;
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <PageHeader :breadcrumb="[{ label: 'Viewers', to: VIEWERS_PATH }]" :actions="headerActions" :menu="headerMenu">
        <template v-if="page.header.showDisabledDone" #right>
          <UTooltip :text="WATCH_IMPORT_COPY.card.waitForFinish">
            <span class="inline-flex">
              <UButton
                color="neutral"
                variant="outline"
                icon="i-lucide-circle-check-big"
                :label="WATCH_IMPORT_COPY.card.done"
                disabled
                class="hidden sm:inline-flex"
              />
              <UButton
                color="neutral"
                variant="outline"
                icon="i-lucide-circle-check-big"
                square
                :aria-label="WATCH_IMPORT_COPY.card.done"
                disabled
                class="sm:hidden"
              />
            </span>
          </UTooltip>
        </template>
      </PageHeader>
    </template>

    <template #body>
      <PageBody>
        <div class="space-y-1">
          <h1 class="text-xl font-bold text-highlighted">{{ WATCH_IMPORT_COPY.mapping.title }}</h1>
          <p v-if="page.showIntro" class="text-sm text-muted">
            {{ WATCH_IMPORT_COPY.mapping.intro }}
          </p>
        </div>

        <UAlert
          v-if="loadError"
          color="error"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="WATCH_IMPORT_COPY.errors.loadFailed"
          :description="loadError.message"
        />

        <UCard v-else-if="page.kind === 'loading'" :ui="{ body: 'p-0 sm:p-0' }">
          <ul class="divide-y divide-default">
            <li v-for="i in 4" :key="i" class="flex items-center justify-between gap-3 px-4 py-3">
              <div class="flex items-center gap-3">
                <USkeleton class="size-8 rounded-full" />
                <div class="space-y-1.5">
                  <USkeleton class="h-4 w-32" />
                  <USkeleton class="h-3 w-44" />
                </div>
              </div>
              <USkeleton class="hidden h-8 w-52 rounded-md sm:block" />
            </li>
          </ul>
        </UCard>

        <UEmpty
          v-else-if="page.kind === 'noData'"
          icon="i-lucide-history"
          :title="WATCH_IMPORT_COPY.noData.title"
          :description="WATCH_IMPORT_COPY.noData.description"
          :actions="[{ label: WATCH_IMPORT_COPY.noData.back, to: VIEWERS_PATH, color: 'neutral', variant: 'outline' }]"
        />

        <UAlert
          v-else-if="page.kind === 'unreadable'"
          color="error"
          variant="subtle"
          icon="i-lucide-octagon-alert"
          :title="page.alertTitle"
          :actions="[
            { label: WATCH_IMPORT_COPY.card.tryAgain, color: 'neutral', variant: 'outline', loading: refreshing, onClick: retry },
            { label: WATCH_IMPORT_COPY.card.done, color: 'neutral', variant: 'link', onClick: () => (doneOpen = true) },
          ]"
        />

        <UEmpty
          v-else-if="page.kind === 'nothing'"
          icon="i-lucide-inbox"
          :title="WATCH_IMPORT_COPY.nothing.title"
          :description="WATCH_IMPORT_COPY.nothing.description"
          :actions="[{ label: WATCH_IMPORT_COPY.card.done, color: 'primary', onClick: () => (doneOpen = true) }]"
        />

        <WatchImportMappingView
          v-else-if="page.kind === 'mapping'"
          :users="page.users"
          :viewers="page.viewers"
          :running="page.run"
          :starting="starting"
          @pick="onPick"
          @start="onStart"
        />

        <WatchImportResultView v-else-if="page.kind === 'result'" :run="page.run" :viewers="page.viewers" @run-again="openMapping" />
      </PageBody>
    </template>
  </UDashboardPanel>

  <WatchImportDoneModal v-model:open="doneOpen" />
</template>
