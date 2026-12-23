<script setup lang="ts">
import type { DefinitionMeta } from '@omnarr/contracts';

import type { SiteForm, SiteTyped } from '~/lib/sites';

const props = defineProps<{ meta: DefinitionMeta; form: SiteForm; adding: boolean; secretsSet: string[] }>();
const typed = defineModel<SiteTyped>('typed', { required: true });

const links = computed(() => props.meta.links.map((link) => ({ value: link, label: link })));
function typeSetting(name: string, value: string | boolean) {
  typed.value = { ...typed.value, settings: { ...typed.value.settings, [name]: value } };
}
</script>

<template>
  <div class="space-y-4">
    <UFormField label="Link" name="baseUrl" help="The site's address. Some sites have mirrors.">
      <USelect :model-value="form.baseUrl" :items="links" class="w-full" @update:model-value="typed = { ...typed, baseUrl: $event }" />
    </UFormField>
    <template v-for="field in form.fields" :key="field.name">
      <UFormField v-if="field.kind === 'select'" :label="field.label" :name="field.name">
        <USelect :model-value="field.value" :items="field.items" class="w-full" @update:model-value="typeSetting(field.name, $event)" />
      </UFormField>
      <UCheckbox
        v-else-if="field.kind === 'checkbox'"
        :model-value="field.value"
        :label="field.label"
        @update:model-value="typeSetting(field.name, $event === true)"
      />
      <SiteLoginField
        v-else-if="field.kind === 'login'"
        :field="field"
        :adding="adding"
        :stored="secretsSet.includes(field.name)"
        :site-link="form.baseUrl"
        @type="typeSetting(field.name, $event)"
      />
      <SiteNote v-else :nodes="field.nodes" class="-mt-2" />
    </template>
    <section v-if="form.about.length">
      <h3 class="text-sm font-medium">About {{ meta.name }}</h3>
      <UAccordion type="multiple" :items="form.about">
        <template #body="{ item }">
          <SiteNote :nodes="item.nodes" />
        </template>
      </UAccordion>
    </section>
  </div>
</template>
