<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { VIEWERS_PATH, WATCH_IMPORT_COPY, WATCH_IMPORT_DELETE_VOLUMES_CMD, WATCH_IMPORT_PATH } from '~/lib/watchImport';

const open = defineModel<boolean>('open', { required: true });
const route = useRoute();
const toast = useToast();
const dismiss = useMutation(api.api.watchImport.dismiss);
const pending = ref(false);

async function onConfirm() {
  pending.value = true;
  try {
    const result = await dismiss({});
    if ('error' in result) {
      toast.add({ title: WATCH_IMPORT_COPY.card.waitForFinish, color: 'warning', icon: 'i-lucide-loader-circle' });
      return;
    }
    open.value = false;
    toast.add({ title: WATCH_IMPORT_COPY.done.toast, color: 'success', icon: 'i-lucide-circle-check' });
    if (route.path === WATCH_IMPORT_PATH) await navigateTo(VIEWERS_PATH, { replace: true });
  } catch {
    toast.add({ title: WATCH_IMPORT_COPY.errors.dismissFailed, color: 'error', icon: 'i-lucide-triangle-alert' });
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="WATCH_IMPORT_COPY.done.title" :description="WATCH_IMPORT_COPY.done.description">
    <template #body>
      <div class="flex flex-col gap-3 text-sm">
        <p class="text-muted">{{ WATCH_IMPORT_COPY.done.commandIntro }}</p>
        <pre class="overflow-x-auto rounded-md bg-elevated px-3 py-2 font-mono text-xs text-highlighted">{{ WATCH_IMPORT_DELETE_VOLUMES_CMD }}</pre>
        <p class="text-muted">{{ WATCH_IMPORT_COPY.done.permanent }}</p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" label="Cancel" :disabled="pending" @click="open = false" />
        <UButton color="primary" icon="i-lucide-circle-check-big" :label="WATCH_IMPORT_COPY.done.confirm" :loading="pending" @click="onConfirm" />
      </div>
    </template>
  </UModal>
</template>
