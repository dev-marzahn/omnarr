<script setup lang="ts">
import type { Skip } from '~/lib/skip';

defineProps<{ skip: Skip | undefined }>();
const emit = defineEmits<{ press: [] }>();
</script>

<template>
  <PlayerSkipFade>
    <div v-if="skip" class="absolute right-4 bottom-22 z-10 flex sm:right-6" @pointermove.stop @keydown.space.stop>
      <UButton
        icon="i-lucide-skip-forward"
        :label="skip.label"
        color="neutral"
        variant="outline"
        class="min-h-11 gap-1.5 bg-black/60 px-3 text-sm font-semibold text-white ring-white/40 backdrop-blur-sm hover:bg-black/80 focus-visible:bg-white focus-visible:text-slate-900 focus-visible:ring-2 focus-visible:ring-black/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:bg-black/80 focus-visible:active:bg-white lg:min-h-12 lg:gap-2 lg:px-4 lg:text-base"
        :ui="{ leadingIcon: 'size-4 lg:size-5' }"
        @click="emit('press')"
      />
    </div>
  </PlayerSkipFade>
</template>
