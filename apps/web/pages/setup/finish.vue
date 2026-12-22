<!--
  Automatic setup: the worker and the download clients, live. Once the
  worker is connected it starts the first-run scan; Continue unlocks when
  that scan has ended.
-->
<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { errorCode } from '~/lib/convexErrors';
import { advanceTarget, canContinue, checklist, COPY, shouldStartScan } from '~/lib/firstRun';

definePageMeta({ layout: 'setup', step: 'finish' });

const { data: status } = useQuery(api.api.system.status, {});
const { data: clients } = useQuery(api.api.downloadClients.get, {});
const { data: scan } = useQuery(api.api.scan.status, {});
const startScan = useMutation(api.api.scan.start);
const advance = useAdvance();

const view = computed(() => (status.value && clients.value ? checklist(status.value, clients.value) : undefined));
const ready = computed(() => Boolean(status.value && scan.value && canContinue(status.value, scan.value)));
const target = computed(() => (scan.value ? advanceTarget(scan.value) : 'done'));

// The first-run scan, once, after the worker connects; "scanRunning" means one has started.
let starting = false;
watch(
  [() => status.value?.worker?.connected, scan],
  async ([connected, current]) => {
    if (!connected || !current || starting || !shouldStartScan(current)) return;
    starting = true;
    await startScan({ trigger: 'firstRun' }).catch((error: unknown) => {
      if (errorCode(error) !== 'scanRunning') starting = false;
    });
  },
  { immediate: true },
);

const pending = ref(false);
async function next() {
  pending.value = true;
  await advance(target.value).finally(() => (pending.value = false));
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <div>
      <h1 class="text-xl font-bold text-highlighted">Automatic setup</h1>
      <p class="text-sm text-muted">omnarr sets up NZBGet and qBittorrent for you. This takes a minute.</p>
    </div>
    <UCard v-if="view">
      <SetupFirstRunChecklist :lines="view.lines" />
      <UAlert v-if="view.mismatch" class="mt-4" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="view.mismatch" />
    </UCard>
    <UAlert v-if="ready && target === 'done'" color="success" variant="subtle" icon="i-lucide-party-popper" :title="COPY.done" />
    <div class="flex items-center gap-2 max-lg:flex-col-reverse max-lg:items-stretch">
      <UButton color="neutral" variant="link" to="/setup/metadata" icon="i-lucide-arrow-left" label="Back" />
      <UButton
        class="lg:ms-auto max-lg:justify-center"
        :disabled="!ready"
        :loading="pending"
        :label="target === 'done' ? 'Find a series or movie' : 'Continue to omnarr'"
        @click="next"
      />
    </div>
  </div>
</template>
