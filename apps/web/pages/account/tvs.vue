<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { TVS_COPY, tvsPageState } from '~/lib/tvs';

definePageMeta({ layout: false });

const { $auth } = useNuxtApp();
const session = $auth.useSession();
const role = useRole();

const { data, error, isLoading } = useQuery(api.devices.viewers.listDevices, {});

const view = computed(() =>
  tvsPageState({
    error: error.value,
    loading: isLoading.value || session.value.isPending,
    viewerId: session.value.data?.user?.id,
    devices: data.value?.devices ?? [],
    truncated: data.value?.truncated ?? false,
  }),
);
</script>

<template>
  <AccountPanel :role="role" :title="TVS_COPY.title">
    <UAlert
      v-if="view.kind === 'error'"
      color="error"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :title="TVS_COPY.loadError"
      :description="view.message"
    />
    <template v-else>
      <p class="text-sm text-muted">{{ TVS_COPY.intro }}</p>
      <UCard v-if="view.kind === 'loading'" :ui="{ body: 'p-0 sm:p-0' }">
        <ul class="divide-y divide-default">
          <li v-for="i in 2" :key="i" class="flex items-center gap-3 px-3.5 py-3">
            <USkeleton class="size-8 rounded-lg" />
            <div class="flex-1 space-y-1.5">
              <USkeleton class="h-4 w-40" />
              <USkeleton class="h-3 w-52" />
            </div>
          </li>
        </ul>
      </UCard>
      <UEmpty v-else-if="view.kind === 'empty'" icon="i-lucide-tv" :title="TVS_COPY.empty.title" :description="TVS_COPY.empty.description" />
      <UAlert v-else-if="view.kind === 'truncatedEmpty'" color="neutral" variant="subtle" icon="i-lucide-tv" :title="TVS_COPY.truncatedEmpty" />
      <template v-else>
        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <ViewersTvs :devices="view.devices" :viewer-id="view.viewerId" subject="self" />
        </UCard>
        <p v-if="view.truncated" class="text-xs text-muted">{{ TVS_COPY.truncated }}</p>
      </template>
    </template>
  </AccountPanel>
</template>
