<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { SiteDefinitionRow } from '@omnarr/contracts';
import type { ComponentPublicInstance } from 'vue';

import { catalogueCount, filterCatalogue, noMatchText, pendingText, supportText, type TypeFilter } from '~/lib/sites';

const selected = defineModel<string>();

const { data: rows, error } = useQuery(api.sites.definitions.list, {});
const search = ref('');
const type = ref<TypeFilter>('all');
const shown = computed(() => filterCatalogue(rows.value ?? [], search.value, type.value));
const types = [
  { value: 'all', label: 'All types' },
  { value: 'public', label: 'Public' },
  { value: 'semi-private', label: 'Semi-private' },
  { value: 'private', label: 'Private' },
];

const choosing = ref(selected.value === undefined);
const picked = computed(() => (choosing.value ? undefined : rows.value?.find((row) => row.definitionId === selected.value)));
const secondLine = (row: SiteDefinitionRow) => pendingText(row) ?? row.description;

const changeButton = useTemplateRef<ComponentPublicInstance>('changeButton');
async function pick(row: SiteDefinitionRow) {
  selected.value = row.definitionId;
  choosing.value = false;
  await nextTick();
  changeButton.value?.$el.focus();
}
</script>

<template>
  <div v-if="picked" class="flex items-center gap-3 rounded-lg px-4 py-3 ring ring-default">
    <div class="min-w-0 flex-1">
      <SiteHeading :site="picked" />
      <p v-if="picked.description" class="text-xs text-muted truncate">{{ picked.description }}</p>
    </div>
    <UButton ref="changeButton" size="xs" color="neutral" variant="outline" label="Change" aria-label="Change site" @click="choosing = true" />
  </div>
  <div v-else class="space-y-2">
    <div class="flex gap-2">
      <UInput v-model="search" icon="i-lucide-search" placeholder="Search sites" class="flex-1" aria-label="Search sites" :autofocus="selected !== undefined" />
      <USelect v-model="type" :items="types" class="w-36" aria-label="Type" />
    </div>
    <UAlert v-if="error" color="error" variant="subtle" title="The site list couldn't be loaded." :description="error.message" />
    <div v-else-if="!rows" class="space-y-2" aria-busy="true" aria-label="Loading sites">
      <USkeleton v-for="n in 6" :key="n" class="h-12 w-full" />
    </div>
    <p v-else-if="rows.length === 0" class="text-sm text-muted">
      No site definitions yet. The worker downloads them when it connects; System › Site definitions can check now.
    </p>
    <p v-else-if="shown.addable.length + shown.blocked.length === 0" class="flex items-center gap-2 text-sm text-muted">
      {{ noMatchText(type) }}
      <UButton v-if="type !== 'all'" color="neutral" variant="link" class="p-0 underline" label="Search all types" @click="type = 'all'" />
    </p>
    <template v-else>
      <p class="text-xs text-muted">{{ catalogueCount(shown) }}</p>
      <ul class="max-h-80 overflow-y-auto divide-y divide-default rounded-lg ring ring-default" role="listbox" aria-label="Sites">
        <li v-for="row in shown.addable" :key="row.definitionId" role="presentation">
          <button
            type="button"
            role="option"
            class="w-full px-3 py-2 text-left hover:bg-elevated/50"
            :class="selected === row.definitionId ? 'bg-elevated' : ''"
            :aria-selected="selected === row.definitionId"
            @click="pick(row)"
          >
            <SiteHeading :site="row">
              <UIcon v-if="selected === row.definitionId" name="i-lucide-check" class="ms-auto text-primary" />
            </SiteHeading>
            <span v-if="secondLine(row)" class="block text-xs" :class="row.pendingUpdate ? 'text-warning' : 'text-muted truncate'">{{ secondLine(row) }}</span>
          </button>
        </li>
        <li v-if="shown.blocked.length" role="presentation" class="bg-elevated/50 px-3 py-1.5 text-xs font-medium text-muted">Can't be added</li>
        <li v-for="row in shown.blocked" :key="row.definitionId" role="option" aria-disabled="true" aria-selected="false" class="px-3 py-2 opacity-60">
          <SiteHeading :site="row" />
          <span class="block text-xs text-muted">{{ supportText(row.support) }}</span>
        </li>
      </ul>
    </template>
  </div>
</template>
