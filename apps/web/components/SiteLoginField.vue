<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue';

import { cookieHelp, USER_AGENT_HELP } from '~/lib/siteNotes';
import type { LoginField } from '~/lib/sites';

const props = defineProps<{ field: LoginField; adding: boolean; stored: boolean; siteLink: string }>();
const emit = defineEmits<{ type: [value: string] }>();

const replacing = ref(false);
const locked = computed(() => props.stored && !replacing.value);
const howToFind = computed(() => {
  if (locked.value || !props.field.help) return undefined;
  return props.field.help === 'cookie' ? cookieHelp(props.siteLink) : USER_AGENT_HELP;
});
const helpId = useId();
const hasHelp = computed(() => replacing.value || howToFind.value !== undefined);

const replaceButton = useTemplateRef<ComponentPublicInstance>('replaceButton');
async function keepStored() {
  emit('type', '');
  replacing.value = false;
  await nextTick();
  replaceButton.value?.$el.focus();
}

const fillUserAgent = () => emit('type', navigator.userAgent);
</script>

<template>
  <UFormField :label="field.label" :name="field.name" :required="adding && field.required">
    <div class="flex gap-2">
      <template v-if="locked">
        <UInput model-value="Stored" disabled icon="i-lucide-lock" class="flex-1" />
        <UButton ref="replaceButton" color="neutral" variant="outline" label="Replace" :aria-label="`Replace ${field.label}`" @click="replacing = true" />
      </template>
      <template v-else>
        <UInput
          :model-value="field.value"
          :type="field.hidden ? 'password' : 'text'"
          :autocomplete="field.hidden ? 'new-password' : 'off'"
          :autofocus="replacing"
          :aria-describedby="hasHelp ? helpId : undefined"
          class="flex-1"
          @update:model-value="emit('type', $event)"
        />
        <UButton v-if="replacing" color="neutral" variant="ghost" label="Keep stored" @click="keepStored" />
      </template>
    </div>
    <template v-if="hasHelp" #help>
      <div class="space-y-2">
        <div :id="helpId" class="space-y-2">
          <p v-if="replacing">Save replaces the stored one. Leave it empty to keep it.</p>
          <SiteNote v-if="howToFind" :nodes="howToFind" />
        </div>
        <UButton
          v-if="howToFind && field.help === 'userAgent'"
          size="xs"
          color="neutral"
          variant="outline"
          icon="i-lucide-globe"
          label="Use this browser's"
          @click="fillUserAgent"
        />
      </div>
    </template>
  </UFormField>
</template>
