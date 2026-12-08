<script setup lang="ts">
import { SHOW_SUBTITLES_OPTIONS } from '~/lib/playbackLanguages';

const open = defineModel<boolean>('open', { required: true });
const toast = useToast();
const { saved, error, draft, saving, persist } = usePlaybackLanguages(open);

async function onSave() {
  const ok = await persist(draft.value);
  if (ok) open.value = false;
  else toast.add({ title: "Your languages couldn't be saved", description: 'Try again.', color: 'error', icon: 'i-lucide-triangle-alert' });
}
</script>

<template>
  <UModal v-model:open="open" title="Playback languages">
    <template #description>
      Picked for you on every play, on every device. Change them in the Player with <strong>Audio and subtitles</strong>; that holds until you leave it.
    </template>
    <template #body>
      <UAlert
        v-if="error"
        color="error"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="Your languages couldn't be loaded."
        :description="error.message"
      />
      <div v-else-if="saved === undefined" class="flex flex-col gap-4" aria-busy="true">
        <USkeleton v-for="row in 3" :key="row" class="h-24 w-full" />
      </div>
      <div v-else class="flex flex-col gap-6">
        <PlaybackLanguagesList v-model="draft.audioLanguages" kind="audio" />
        <PlaybackLanguagesList v-model="draft.subtitleLanguages" kind="subtitles" />
        <UFormField label="Show subtitles" help="Subtitles for foreign dialogue always show.">
          <URadioGroup v-model="draft.showSubtitles" :items="SHOW_SUBTITLES_OPTIONS" />
        </UFormField>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="outline" label="Cancel" @click="open = false" />
        <UButton label="Save" :loading="saving" :disabled="saved === undefined" @click="onSave" />
      </div>
    </template>
  </UModal>
</template>
