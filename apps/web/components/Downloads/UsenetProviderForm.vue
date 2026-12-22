<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { DownloadClientsDetail, UsenetBackupServerDetail } from '@omnarr/contracts';

import {
  configStateText,
  mainServerLimitText,
  needsLoginTest,
  nzbgetConnectionText,
  providerTestText,
  SAVE_CANCELLED_TEXT,
  saveStepAfterTest,
  testOfServer,
  usageText,
  usenetLimitFromValues,
  type ProviderValues,
  type SaveInFlight,
  type UsenetLimitValues,
} from '~/lib/downloads';

const props = withDefaults(
  defineProps<{
    usenet: DownloadClientsDetail['usenet'];
    workerConnected: boolean;
    /** A backup server: its id (the form makes a new one's) and, once saved, what is stored. */
    backup?: { id: string; server?: UsenetBackupServerDetail };
    saveLeads?: boolean;
  }>(),
  { backup: undefined, saveLeads: true },
);
const emit = defineEmits<{ saved: []; unsaved: [boolean] }>();

const testUsenetServer = useMutation(api.api.downloadClients.testUsenetServer);
const saveUsenet = useMutation(api.api.downloadClients.saveUsenet);
const saveUsenetBackup = useMutation(api.api.downloadClients.saveUsenetBackup);

/** The stored server, kept current by the query. */
const stored = computed(() => (props.backup ? props.backup.server : props.usenet.server));
const server = stored.value;
const hasPassword = computed(() => (props.backup ? props.backup.server?.hasPassword === true : props.usenet.hasPassword));
const testOnOpen = props.usenet.providerTest?.jobId;
const providerTest = computed(() => testOfServer(props.usenet.providerTest, props.backup?.id, testOnOpen));
const nzbgetConnection = computed(() => (props.backup ? undefined : nzbgetConnectionText(props.usenet.nzbgetReachable, props.workerConnected)));
const state = reactive({
  host: server?.host ?? '',
  port: server?.port ?? 563,
  ssl: server?.ssl ?? true,
  username: server?.username ?? '',
  password: '',
  connections: server?.connections ?? 20,
});
const priority = ref(props.backup?.server?.priority ?? 1);
const limitFields = reactive<UsenetLimitValues>({
  monthlyLimitGb: server?.limit?.monthlyLimitGb,
  resetDay: server?.limit?.resetDay ?? 1,
});

const values = (): ProviderValues => ({ ...state, host: state.host.trim() });
const limit = computed(() => usenetLimitFromValues(limitFields));
const loginInput = () => {
  const { password, ...rest } = values();
  return { ...rest, ...(password ? { password } : {}) };
};
const limitChanged = computed(() => {
  const current = stored.value?.limit;
  if (limit.value === 'invalid') return true;
  if (limit.value === 'noLimit') return current !== undefined;
  return limit.value.monthlyLimitGb !== current?.monthlyLimitGb || limit.value.resetDay !== current.resetDay;
});
const priorityChanged = computed(() => props.backup !== undefined && priority.value !== props.backup.server?.priority);

const saveInFlight = ref<SaveInFlight>();
const storing = ref(false);
const error = ref<string>();

const complete = computed(() => state.host.trim() !== '' && state.port >= 1 && state.port <= 65_535 && state.connections >= 1);
const testNeeded = computed(() => needsLoginTest(values(), stored.value));
const unsaved = computed(() => testNeeded.value || limitChanged.value || priorityChanged.value);
const busy = computed(() => saveInFlight.value !== undefined || storing.value);
const canSave = computed(() => !busy.value && complete.value && limit.value !== 'invalid' && unsaved.value);
const result = computed(() => (providerTest.value ? providerTestText(providerTest.value, props.workerConnected) : undefined));

watch(unsaved, (value) => emit('unsaved', value), { immediate: true });

async function save() {
  if (!canSave.value) return;
  error.value = undefined;
  if (!testNeeded.value) return store();
  saveInFlight.value = { values: values(), testBefore: props.usenet.providerTest?.jobId, backupId: props.backup?.id };
  try {
    await testUsenetServer({ input: loginInput(), ...(props.backup ? { backupId: props.backup.id } : {}) });
  } catch {
    saveInFlight.value = undefined;
    error.value = "The login test couldn't be started. Try again.";
  }
}

watch([() => props.usenet.providerTest, () => values()], () => {
  if (!saveInFlight.value) return;
  const step = saveStepAfterTest(saveInFlight.value, values(), props.usenet.providerTest);
  if (step === 'waitForTest') return;
  saveInFlight.value = undefined;
  if (step === 'save') void store();
  if (step === 'formChanged' || step === 'testReplaced') error.value = SAVE_CANCELLED_TEXT[step];
});

async function store() {
  if (limit.value === 'invalid') {
    error.value = SAVE_CANCELLED_TEXT.formChanged;
    return;
  }
  storing.value = true;
  const input = { ...loginInput(), limit: limit.value === 'noLimit' ? undefined : limit.value };
  try {
    if (props.backup) await saveUsenetBackup({ backupId: props.backup.id, input, priority: priority.value });
    else await saveUsenet({ input });
    state.password = '';
    emit('saved');
  } catch {
    error.value = props.backup ? "The backup server couldn't be saved. Try again." : "The provider couldn't be saved. Try again.";
  } finally {
    storing.value = false;
  }
}

/** The applied-state line's clock, ticking every 30 s. */
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  timer = setInterval(() => (now.value = Date.now()), 30_000);
});
onBeforeUnmount(() => clearInterval(timer));

const backupUsage = computed(() => usageText(props.backup?.server?.limit, props.backup?.server?.usage, now.value));
const mainServerLimit = computed(() => (props.backup ? undefined : mainServerLimitText(props.usenet, now.value)));
</script>

<template>
  <UForm :state="state" class="space-y-4" @submit="save">
    <div class="flex gap-3">
      <UFormField label="Host" name="host" required class="flex-1">
        <UInput v-model="state.host" placeholder="news.provider.example" autocomplete="off" class="w-full font-mono" />
      </UFormField>
      <UFormField label="Port" name="port" required class="w-28">
        <UInputNumber v-model="state.port" :min="1" :max="65535" :format-options="{ useGrouping: false }" class="w-full" />
      </UFormField>
    </div>
    <div class="grid gap-4 sm:grid-cols-2">
      <UFormField label="Username" name="username">
        <UInput v-model="state.username" autocomplete="off" class="w-full" />
      </UFormField>
      <UFormField label="Password" name="password">
        <UInput v-model="state.password" type="password" autocomplete="off" :placeholder="hasPassword ? 'Stored' : ''" class="w-full" />
      </UFormField>
    </div>
    <div class="flex flex-wrap items-start gap-x-6 gap-y-3">
      <USwitch v-model="state.ssl" label="Use SSL" class="mt-7" />
      <UFormField label="Connections" name="connections" help="Your plan's maximum." class="w-40">
        <UInputNumber v-model="state.connections" :min="1" class="w-full" />
      </UFormField>
      <UFormField v-if="backup" label="Priority" name="priority" help="1 is tried first after the main server." class="w-40">
        <UInputNumber v-model="priority" :min="1" :max="9" class="w-full" />
      </UFormField>
    </div>
    <div class="flex flex-wrap items-start gap-x-6 gap-y-3">
      <UFormField label="Monthly limit (GB)" name="monthlyLimitGb" help="Blank: no limit." class="w-44">
        <UInputNumber v-model.optional="limitFields.monthlyLimitGb" :min="0.001" :step="1" :step-snapping="false" placeholder="No limit" class="w-full" />
      </UFormField>
      <UFormField label="Resets on day" name="resetDay" help="Your plan's billing day." class="w-40">
        <UInputNumber v-model.optional="limitFields.resetDay" :min="1" :max="28" :disabled="!limitFields.monthlyLimitGb" class="w-full" />
      </UFormField>
    </div>
    <UAlert
      v-if="mainServerLimit?.reached"
      :color="mainServerLimit.color"
      variant="subtle"
      icon="i-lucide-circle-pause"
      :title="mainServerLimit.title"
      :description="mainServerLimit.description"
    />
    <div v-else-if="mainServerLimit" class="space-y-1 text-sm text-muted">
      <p v-if="mainServerLimit.usage">{{ mainServerLimit.usage }}</p>
      <p>{{ mainServerLimit.rule }}</p>
    </div>
    <p v-else-if="backupUsage" class="text-sm" :class="backup?.server?.usage?.limitReached ? 'text-warning' : 'text-muted'">{{ backupUsage }}</p>
    <div v-if="nzbgetConnection" class="flex items-start gap-4">
      <div class="flex-1">
        <p class="text-sm font-medium text-highlighted">Connection</p>
        <p v-if="nzbgetConnection.description" class="text-xs" :class="nzbgetConnection.color === 'error' ? 'text-error' : 'text-muted'">
          {{ nzbgetConnection.description }}
        </p>
      </div>
      <UBadge size="sm" variant="subtle" :color="nzbgetConnection.color" :label="nzbgetConnection.label" />
    </div>

    <UAlert
      v-if="result"
      :color="result.color"
      variant="subtle"
      :icon="result.color === 'success' ? 'i-lucide-circle-check' : result.color === 'error' ? 'i-lucide-triangle-alert' : 'i-lucide-loader'"
      :title="result.title"
      :description="result.description"
    />
    <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="error" />

    <div class="flex flex-wrap items-center gap-2 border-t border-default pt-4">
      <p class="flex-1 min-w-48 text-xs text-muted">
        {{ configStateText(usenet, now) }}
      </p>
      <slot name="actions" />
      <UButton
        type="submit"
        :color="saveLeads ? 'primary' : 'neutral'"
        :variant="saveLeads ? 'solid' : 'outline'"
        label="Save"
        :loading="busy"
        :disabled="!canSave"
      />
    </div>
  </UForm>
</template>
