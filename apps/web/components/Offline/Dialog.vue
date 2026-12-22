<script setup lang="ts">
import type { OfflineDialog } from '~/lib/offlineDialogs';

defineProps<{ dialog: OfflineDialog }>();
const emit = defineEmits<{ close: [confirmed: boolean]; 'update:open': [open: boolean] }>();
const confirmed = ref(false);

function answer(confirms: boolean) {
  confirmed.value = confirms;
  emit('update:open', false);
}

const historyPosition = (): unknown => window.history.state?.position;
const openedAt = historyPosition();
const stopHandlingBack = useRouter().beforeEach(() => {
  emit('update:open', false);
  return historyPosition() === openedAt;
});
onScopeDispose(stopHandlingBack);
</script>

<template>
  <UModal
    :title="dialog.title"
    :description="dialog.text"
    :close="false"
    :ui="{ footer: 'flex-col items-stretch gap-2' }"
    @update:open="emit('update:open', $event)"
    @after:leave="emit('close', confirmed)"
  >
    <template v-if="dialog.steps" #body>
      <ol class="space-y-4">
        <li v-for="(step, index) in dialog.steps" :key="step.label" class="flex gap-3">
          <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-elevated ring ring-default">
            <UIcon :name="step.icon" class="size-5 text-highlighted" />
          </span>
          <span class="min-w-0 self-center">
            <span class="block text-highlighted">{{ index + 1 }}. {{ step.label }}</span>
            <span v-if="step.hint" class="block text-sm text-muted">{{ step.hint }}</span>
          </span>
        </li>
      </ol>
    </template>
    <template #footer>
      <UButton
        v-for="(button, index) in dialog.buttons"
        :key="button.label"
        :label="button.label"
        :color="button.color"
        :variant="index === 0 ? 'solid' : 'outline'"
        size="lg"
        block
        @click="answer(button.confirms)"
      />
    </template>
  </UModal>
</template>
