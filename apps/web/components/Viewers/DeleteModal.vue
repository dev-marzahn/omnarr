<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { ViewerDto } from '@omnarr/contracts';

import { deleteViewerConfirm, viewerRefusal, VIEWERS_COPY } from '~/lib/viewers';

const props = defineProps<{ viewer: ViewerDto }>();
const open = defineModel<boolean>('open', { required: true });
const toast = useToast();
const remove = useMutation(api.api.viewers.remove);

const confirm = computed(() => deleteViewerConfirm(props.viewer));
const pending = ref(false);

async function onDelete() {
  pending.value = true;
  try {
    const result = await remove({ id: props.viewer.id });
    open.value = false;
    if ('error' in result) {
      const refusal = viewerRefusal(result.error);
      if ('gone' in refusal) toast.add({ title: refusal.gone, color: 'warning', icon: 'i-lucide-user-x' });
    }
  } catch {
    toast.add({ title: VIEWERS_COPY.failed, color: 'error', icon: 'i-lucide-triangle-alert' });
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="confirm.title" :description="confirm.description">
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
        <UButton color="error" icon="i-lucide-trash-2" :label="confirm.confirm" :loading="pending" @click="onDelete" />
      </div>
    </template>
  </UModal>
</template>
