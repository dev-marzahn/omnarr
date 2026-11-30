<script setup lang="ts">
import { mediaUrl } from '~/lib/media';

defineProps<{ back: { label: string; to: string | Record<string, unknown> }; backdropUrl?: string }>();
const failed = ref(false);
const { convex } = useUrls();
</script>

<template>
  <section class="relative -mx-4 -mt-6 overflow-hidden border-b border-default sm:-mx-6">
    <div v-if="backdropUrl && !failed" class="absolute inset-0" aria-hidden="true">
      <img :src="mediaUrl(backdropUrl, convex)" alt="" class="size-full object-cover opacity-[.34]" @error="failed = true" />
      <div class="absolute inset-0 bg-gradient-to-t from-(--ui-bg) via-(--ui-bg)/60 to-transparent" />
    </div>
    <div class="relative space-y-3 px-4 pb-6 pt-4 sm:px-6">
      <UButton :to="back.to" icon="i-lucide-chevron-left" :label="back.label" color="neutral" variant="link" class="-ms-2.5" />
      <slot />
    </div>
  </section>
</template>
