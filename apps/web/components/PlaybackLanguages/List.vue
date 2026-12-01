<script setup lang="ts">
import { languageName, type PreferredLanguage } from '@omnarr/contracts';

import { addableLanguages, LANGUAGE_LISTS, moved, removed } from '~/lib/playbackLanguages';

const props = defineProps<{ kind: keyof typeof LANGUAGE_LISTS }>();
const languages = defineModel<PreferredLanguage[]>({ required: true });

const words = computed(() => LANGUAGE_LISTS[props.kind]);
const addable = computed(() => addableLanguages(languages.value));
const adding = ref<PreferredLanguage>();

watch(adding, async (language) => {
  if (language === undefined) return;
  languages.value = [...languages.value, language];
  await nextTick();
  adding.value = undefined;
});
</script>

<template>
  <fieldset class="flex flex-col gap-2">
    <legend class="mb-1">
      <span class="block font-medium text-highlighted">{{ words.title }}</span>
      <span class="block text-sm text-muted">{{ words.description }}</span>
    </legend>
    <ol v-if="languages.length > 0" class="divide-y divide-default rounded-md border border-default">
      <li v-for="(language, index) in languages" :key="language" class="flex items-center gap-3 py-1 ps-4 pe-1">
        <span class="w-4 text-muted tabular-nums">{{ index + 1 }}</span>
        <span class="min-w-0 flex-1 truncate">{{ languageName(language) }}</span>
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-arrow-up"
          :aria-label="`Move ${languageName(language)} up`"
          :disabled="index === 0"
          @click="languages = moved(languages, index, -1)"
        />
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-arrow-down"
          :aria-label="`Move ${languageName(language)} down`"
          :disabled="index === languages.length - 1"
          @click="languages = moved(languages, index, 1)"
        />
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-x"
          :aria-label="`Remove ${languageName(language)}`"
          @click="languages = removed(languages, index)"
        />
      </li>
    </ol>
    <p v-else class="rounded-md border border-dashed border-default px-4 py-3 text-muted">{{ words.empty }}</p>
    <USelectMenu
      v-model="adding"
      :items="addable"
      value-key="value"
      icon="i-lucide-plus"
      placeholder="Add a language"
      :search-input="{ placeholder: 'Search languages' }"
      :aria-label="`Add a language to ${words.title}`"
      class="w-full"
    />
  </fieldset>
</template>
