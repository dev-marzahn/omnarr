<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import { DEVICE_NAME_MAX_LENGTH, formatDeviceCode, normalizeDeviceCode, type LookupDeviceCodeResult } from '@omnarr/contracts';

import { approveErrorText, canPickViewer, initialLinkCode, initialTvName, isCompleteCode, lookupStatusText, selectedViewerFor } from '~/lib/link';

definePageMeta({ layout: 'auth' });

const { $convex } = useNuxtApp();
const route = useRoute();

const code = ref(initialLinkCode(route.query.code));
const lookup = ref<Extract<LookupDeviceCodeResult, { status: 'pending' }> | null>(null);
const selectedViewerId = ref<string>();
const tvName = ref('');
const error = ref<string>();
const approvedViewer = ref<string>();
const checking = ref(false);
const approving = ref(false);

async function checkCode() {
  error.value = undefined;
  approvedViewer.value = undefined;
  const normalized = normalizeDeviceCode(code.value);
  if (!normalized) return;
  checking.value = true;
  try {
    const result = await $convex.mutation(api.devices.code.lookupCode, { code: normalized });
    if (result.status === 'pending') {
      lookup.value = result;
      code.value = result.code;
      selectedViewerId.value = selectedViewerFor(result, selectedViewerId.value);
      tvName.value = result.isFirstViewer ? initialTvName(result) : '';
    } else {
      lookup.value = null;
      error.value = lookupStatusText(result.status);
    }
  } catch {
    error.value = 'Could not reach the server. Try again.';
  } finally {
    checking.value = false;
  }
}

if (isCompleteCode(code.value)) {
  onMounted(() => void checkCode());
}

const viewerItems = computed(() => (lookup.value ? lookup.value.viewers.map((viewer) => ({ label: viewer.username, value: viewer.id })) : []));

const singleViewerName = computed(() => lookup.value?.viewers[0]?.username ?? '');

function cancelApproval() {
  lookup.value = null;
  error.value = undefined;
}

async function approve() {
  if (!lookup.value || !selectedViewerId.value) return;
  error.value = undefined;
  approving.value = true;
  try {
    const result = await $convex.mutation(api.devices.code.approveCode, {
      code: normalizeDeviceCode(lookup.value.code),
      viewerId: selectedViewerId.value,
      deviceName: lookup.value.isFirstViewer ? tvName.value : undefined,
    });
    if ('ok' in result) {
      approvedViewer.value = result.viewerUsername;
      lookup.value = null;
    } else {
      error.value = approveErrorText(result.error);
    }
  } catch {
    error.value = 'Could not approve the code. Try again.';
  } finally {
    approving.value = false;
  }
}

function formatInput() {
  if (isCompleteCode(code.value)) code.value = formatDeviceCode(code.value);
}
</script>

<template>
  <div class="flex flex-col gap-5">
    <div class="flex flex-col items-center gap-2.5 text-center">
      <span class="size-9 rounded-[10px] bg-inverted text-inverted grid place-items-center">
        <UIcon name="i-lucide-tv" class="size-5" />
      </span>
      <div>
        <h1 class="text-xl font-bold text-highlighted">Sign in on TV</h1>
        <p class="text-sm text-muted">Enter the code shown on your TV</p>
      </div>
    </div>

    <UCard>
      <div v-if="approvedViewer" class="flex flex-col gap-4">
        <UAlert color="success" variant="subtle" icon="i-lucide-circle-check" :title="`${approvedViewer} is signed in on the TV.`" />
      </div>

      <UForm v-else-if="lookup" :state="{ selectedViewerId, tvName }" class="flex flex-col gap-4" @submit="approve">
        <p v-if="!canPickViewer(lookup)" class="text-base font-medium text-highlighted">Sign in a TV as {{ singleViewerName }}?</p>

        <UFormField v-if="canPickViewer(lookup)" label="Sign in as" name="viewer">
          <USelect v-model="selectedViewerId" :items="viewerItems" value-key="value" class="w-full" />
        </UFormField>

        <UFormField v-if="lookup.isFirstViewer" label="TV name" name="tvName">
          <UInput v-model="tvName" :maxlength="DEVICE_NAME_MAX_LENGTH" placeholder="Living room" class="w-full" />
        </UFormField>

        <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="error" />

        <div class="flex gap-2">
          <UButton color="neutral" variant="outline" block @click="cancelApproval">Cancel</UButton>
          <UButton type="submit" block :loading="approving">Sign in</UButton>
        </div>
      </UForm>

      <UForm v-else :state="{ code }" class="flex flex-col gap-4" @submit="checkCode">
        <UFormField label="TV code" name="code" required>
          <UInput
            v-model="code"
            autocomplete="one-time-code"
            placeholder="KDRW-7HXP"
            class="w-full font-mono uppercase tracking-widest"
            autofocus
            @blur="formatInput"
          />
        </UFormField>

        <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="error" />

        <UButton type="submit" block :loading="checking">Continue</UButton>
      </UForm>
    </UCard>
  </div>
</template>
