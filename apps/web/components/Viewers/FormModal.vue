<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { ViewerDto } from '@omnarr/contracts';

import {
  emptyFieldErrors,
  focusViewerPassword,
  initialViewerValues,
  type ViewerFieldErrors,
  type ViewerFormTarget,
  viewerRefusal,
  type ViewerValues,
  VIEWERS_COPY,
  viewerForm,
} from '~/lib/viewers';

const props = defineProps<{ target: ViewerFormTarget }>();
const emit = defineEmits<{ created: [viewer: ViewerDto] }>();
const open = defineModel<boolean>('open', { required: true });
const toast = useToast();

const create = useAction(api.api.viewers.create);
const rename = useMutation(api.api.viewers.rename);
const resetPassword = useAction(api.api.viewers.resetPassword);

async function submitTarget({ username, password }: ViewerValues) {
  const { target } = props;
  switch (target.kind) {
    case 'add': {
      const result = await create({ username, password });
      if ('error' in result) return result.error;
      emit('created', result.viewer);
      return null;
    }
    case 'rename': {
      const result = await rename({ id: target.viewer.id, username });
      return 'error' in result ? result.error : null;
    }
    case 'reset': {
      const result = await resetPassword({ id: target.viewer.id, password });
      return 'error' in result ? result.error : null;
    }
  }
}

const form = computed(() => viewerForm(props.target));
const values = reactive<ViewerValues>({ username: '', password: '' });
const errors = ref<ViewerFieldErrors>({});
const reveal = ref(false);
const pending = ref(false);

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    Object.assign(values, initialViewerValues(props.target));
    errors.value = {};
    reveal.value = false;
  },
  { immediate: true },
);

const LABELS = { username: 'Username', password: 'Password' } as const;
const passwordLabel = computed(() => (props.target.kind === 'reset' ? 'New password' : LABELS.password));
const focusPassword = computed(() => focusViewerPassword(props.target));

async function onSubmit() {
  errors.value = emptyFieldErrors(values, form.value.fields);
  if (Object.keys(errors.value).length > 0) return;
  pending.value = true;
  try {
    const error = await submitTarget(values);
    if (!error) {
      open.value = false;
      return;
    }
    const refusal = viewerRefusal(error);
    if ('field' in refusal) errors.value = { [refusal.field]: refusal.text };
    else {
      open.value = false;
      toast.add({ title: refusal.gone, color: 'warning', icon: 'i-lucide-user-x' });
    }
  } catch {
    toast.add({ title: VIEWERS_COPY.failed, color: 'error', icon: 'i-lucide-triangle-alert' });
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="form.title" :description="form.description">
    <template #body>
      <UForm id="viewer-form" :state="values" class="flex flex-col gap-4" @submit="onSubmit">
        <UFormField v-if="form.fields.includes('username')" :label="LABELS.username" name="username" :error="errors.username">
          <UInput v-model="values.username" autocomplete="off" autocapitalize="none" spellcheck="false" class="w-full" :autofocus="!focusPassword" />
        </UFormField>
        <UFormField v-if="form.fields.includes('password')" :label="passwordLabel" name="password" :error="errors.password">
          <UInput
            v-model="values.password"
            :type="reveal ? 'text' : 'password'"
            autocomplete="new-password"
            class="w-full"
            :autofocus="focusPassword"
            :ui="{ trailing: 'pe-1' }"
          >
            <template #trailing>
              <UButton
                color="neutral"
                variant="link"
                size="sm"
                :icon="reveal ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                :aria-label="reveal ? 'Hide password' : 'Show password'"
                @click="reveal = !reveal"
              />
            </template>
          </UInput>
        </UFormField>
      </UForm>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
        <UButton type="submit" form="viewer-form" :label="form.submit.label" :loading="pending" />
      </div>
    </template>
  </UModal>
</template>
