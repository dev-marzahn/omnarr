<script setup lang="ts">
import type { OfflineTitle } from '~/lib/offline/record';

const props = defineProps<{ title: OfflineTitle; playable: boolean }>();
const emit = defineEmits<{ emptied: [] }>();
const { view, canDownload, offer, isStarting, actions } = useUnitDownload(() => ({ unitId: props.title.unitId, playable: props.playable, offerWanted: true }));

const downloadButton = useTemplateRef('downloadButton');

watch(
  view,
  (now) => {
    if (now || document.activeElement !== document.body) return;
    if (downloadButton.value) downloadButton.value.$el.focus();
    else emit('emptied');
  },
  { flush: 'post' },
);
</script>

<template>
  <OfflineBlock v-if="view && !canDownload" :view="view" class="max-w-md" @leave="actions.leave(title.unitId)" @retry="actions.tryAgain(title.unitId)" />
  <p v-else-if="canDownload && !offer.canPlay" class="flex max-w-md gap-2 text-sm text-muted">
    <UIcon name="i-lucide-info" class="mt-0.5 size-4 shrink-0" />
    This phone can't play this file, so it can't be downloaded.
  </p>
  <div v-else-if="canDownload" class="max-w-md space-y-2">
    <UButton
      ref="downloadButton"
      icon="i-lucide-download"
      size="lg"
      color="neutral"
      variant="outline"
      class="w-full"
      :loading="isStarting"
      @click="actions.download(title)"
    >
      <span>Download</span>
      <span v-if="offer.size" class="ms-auto text-sm font-normal text-muted tabular-nums">{{ offer.size }}</span>
    </UButton>
    <p v-if="offer.otherAudio" class="flex items-center gap-2 text-sm text-muted">
      <UIcon name="i-lucide-languages" class="size-4 shrink-0" />
      Plays in {{ offer.otherAudio }} on this phone.
    </p>
    <p v-if="view" role="status" class="text-sm text-muted">Your phone deleted this download.</p>
  </div>
</template>
