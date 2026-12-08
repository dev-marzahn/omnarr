<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui';
import { api } from '@omnarr/backend/api';
import type { ViewerDto } from '@omnarr/contracts';

import { TVS_COPY, tvsForViewer } from '~/lib/tvs';
import { addedOn, type ViewerDialog, VIEWERS_COPY, viewersOnly } from '~/lib/viewers';

const { data, error, isLoading } = useQuery(api.api.viewers.list, {});
const { data: devicesData, error: devicesError } = useQuery(api.devices.viewers.listDevices, {});
const viewers = computed(() => viewersOnly(data.value ?? []));
const devices = computed(() => devicesData.value?.devices ?? []);
const tvsOf = (viewer: ViewerDto) => tvsForViewer(devices.value, viewer.id);

const dialog = ref<ViewerDialog>({ kind: 'add' });
const shown = ref(false);
const show = (next: ViewerDialog) => {
  dialog.value = next;
  shown.value = true;
};

const addViewer = () => show({ kind: 'add' });
const menu = (viewer: ViewerDto): DropdownMenuItem[][] => [
  [
    { label: 'Rename', icon: 'i-lucide-pencil', onSelect: () => show({ kind: 'rename', viewer }) },
    { label: 'Reset password', icon: 'i-lucide-key-round', onSelect: () => show({ kind: 'reset', viewer }) },
  ],
  [{ label: `Delete ${viewer.username}`, icon: 'i-lucide-trash-2', color: 'error', onSelect: () => show({ kind: 'delete', viewer }) }],
];
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <PageHeader title="Viewers" :actions="[{ label: 'Add viewer', icon: 'i-lucide-plus', primary: true, onClick: addViewer }]" />
    </template>
    <template #body>
      <PageBody>
        <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="VIEWERS_COPY.loadError" :description="error.message" />
        <template v-else>
          <p class="text-sm text-muted">{{ VIEWERS_COPY.intro }}</p>
          <WatchImportViewersCard />
          <UAlert
            v-if="devicesError"
            color="error"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            :title="TVS_COPY.devicesLoadError"
            :description="devicesError.message"
          />
          <p v-if="devicesData?.truncated" class="text-xs text-muted">{{ TVS_COPY.truncated }}</p>
          <UCard v-if="isLoading" :ui="{ body: 'p-0 sm:p-0' }">
            <ul class="divide-y divide-default">
              <li v-for="i in 3" :key="i" class="flex items-center gap-3 px-4 py-3">
                <USkeleton class="size-8 rounded-full" />
                <div class="flex-1 space-y-1.5">
                  <USkeleton class="h-4 w-32" />
                  <USkeleton class="h-3 w-24" />
                </div>
              </li>
            </ul>
          </UCard>
          <UEmpty
            v-else-if="viewers.length === 0"
            icon="i-lucide-users"
            :title="VIEWERS_COPY.empty.title"
            :description="VIEWERS_COPY.empty.description"
            :actions="[{ label: 'Add viewer', icon: 'i-lucide-plus', onClick: addViewer }]"
          />
          <UCard v-else :ui="{ body: 'p-0 sm:p-0' }">
            <ul class="divide-y divide-default">
              <li v-for="viewer in viewers" :key="viewer.id" class="flex flex-col gap-3 px-4 py-3">
                <div class="flex items-center gap-3">
                  <UAvatar :text="viewer.username.slice(0, 1).toUpperCase()" size="md" />
                  <div class="min-w-0 flex-1">
                    <p class="truncate font-medium text-highlighted">{{ viewer.username }}</p>
                    <p class="text-sm text-muted">{{ addedOn(viewer) }}</p>
                  </div>
                  <UDropdownMenu :items="menu(viewer)" :content="{ align: 'end' }">
                    <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" square :aria-label="`Actions for ${viewer.username}`" />
                  </UDropdownMenu>
                </div>
                <div v-if="tvsOf(viewer).length > 0" class="rounded-lg border border-default bg-elevated/40">
                  <ViewersTvs :devices="tvsOf(viewer)" :viewer-id="viewer.id" :subject="{ username: viewer.username }" />
                </div>
              </li>
            </ul>
          </UCard>
        </template>
      </PageBody>
    </template>
  </UDashboardPanel>

  <ViewersDeleteModal v-if="dialog.kind === 'delete'" v-model:open="shown" :viewer="dialog.viewer" />
  <ViewersFormModal v-else v-model:open="shown" :target="dialog" />
</template>
