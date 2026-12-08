<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { DeviceSummaryDto } from '@omnarr/contracts';

import { signOutTv, signOutTvConfirm, TVS_COPY, tvTimestamps, type TvSubject } from '~/lib/tvs';
import { formatAddedDate } from '~/lib/viewers';

const props = defineProps<{
  devices: readonly DeviceSummaryDto[];
  viewerId: string;
  subject: TvSubject;
}>();

const toast = useToast();
const revoke = useMutation(api.devices.viewers.revokeDevice);

const lastUsedFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const target = ref<DeviceSummaryDto | null>(null);
const confirmOpen = ref(false);
const pending = ref(false);

const confirm = computed(() => (target.value ? signOutTvConfirm(target.value, props.subject) : null));

function askSignOut(device: DeviceSummaryDto) {
  target.value = device;
  confirmOpen.value = true;
}

async function onConfirmSignOut() {
  if (!target.value) return;
  pending.value = true;
  const outcome = await signOutTv(revoke, { deviceId: target.value.id, viewerId: props.viewerId });
  pending.value = false;
  confirmOpen.value = false;
  if ('notice' in outcome) toast.add(outcome.notice);
}
</script>

<template>
  <ul class="divide-y divide-default">
    <li v-for="device in devices" :key="device.id" class="flex items-center gap-3 px-3.5 py-3">
      <span class="size-8 shrink-0 rounded-lg bg-elevated text-muted grid place-items-center">
        <UIcon name="i-lucide-tv" class="size-4" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-highlighted">{{ device.displayName }}</p>
        <p class="text-xs text-muted">{{ tvTimestamps(device, formatAddedDate, lastUsedFormat.format) }}</p>
      </div>
      <UButton color="neutral" variant="outline" size="xs" :label="TVS_COPY.signOutLabel" class="shrink-0" @click="askSignOut(device)" />
    </li>
  </ul>

  <UModal v-if="confirm" v-model:open="confirmOpen" :title="confirm.title" :description="confirm.description">
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="confirmOpen = false" />
        <UButton color="error" icon="i-lucide-log-out" :label="confirm.confirm" :loading="pending" @click="onConfirmSignOut" />
      </div>
    </template>
  </UModal>
</template>
