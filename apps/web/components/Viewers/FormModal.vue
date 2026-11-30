<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { emptyFieldErrors, type ViewerFieldErrors, type ViewerFormTarget, viewerRefusal, type ViewerValues, VIEWERS_COPY, viewerForm } from '~/lib/viewers';

const props = defineProps<{ target: ViewerFormTarget }>();
const open = defineModel<boolean>('open', { required: true });
const toast = useToast();

const create = useAction(api.api.viewers.create);
const rename = useMutation(api.api.viewers.rename);
const resetPassword = useAction(api.api.viewers.resetPassword);

function send({ username, password }: ViewerValues) {
  const { target } = props;
  switch (target.kind) {
    case 'add':
      return create({ username, password });
    case 'rename':
      return rename({ id: target.viewer.id, username });
    case 'reset':
      return resetPassword({ id: target.viewer.id, password });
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
    const { target } = props;
    Object.assign(values, { username: target.kind === 'rename' ? target.viewer.username : '', password: '' });
    errors.value = {};
    reveal.value = false;
  },
  { immediate: true },
);

const LABELS = { username: 'Username', password: 'Password' } as const;
const passwordLabel = computed(() => (props.target.kind === 'reset' ? 'New password' : LABELS.password));

async function onSubmit() {
  errors.value = emptyFieldErrors(values, form.value.fields);
  if (Object.keys(errors.value).length > 0) return;
  pending.value = true;
  try {
    const result = await send(values);
    if (!('error' in result)) {
      open.value = false;
      return;
    }
    const refusal = viewerRefusal(result.error);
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
          <UInput v-model="values.username" autocomplete="off" autocapitalize="none" spellcheck="false" class="w-full" autofocus />
        </UFormField>
        <UFormField v-if="form.fields.includes('password')" :label="passwordLabel" name="password" :error="errors.password">
          <UInput
            v-model="values.password"
            :type="reveal ? 'text' : 'password'"
            autocomplete="new-password"
            class="w-full"
            :autofocus="target.kind === 'reset'"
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
