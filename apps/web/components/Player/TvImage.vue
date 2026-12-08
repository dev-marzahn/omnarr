<script setup lang="ts">
import { mediaUrl } from '~/lib/media';

const props = withDefaults(defineProps<{ src?: string; alt?: string; imgClass?: string; wrapperClass?: string; decorative?: boolean }>(), {
  src: undefined,
  alt: '',
  imgClass: 'size-full object-cover',
  wrapperClass: undefined,
  decorative: false,
});

const { convex } = useUrls();
const failed = ref(false);
watch(
  () => props.src,
  () => {
    failed.value = false;
  },
);

const url = computed(() => mediaUrl(props.src, convex));
const shown = computed(() => Boolean(url.value) && !failed.value);
</script>

<template>
  <div v-if="shown && wrapperClass" :class="wrapperClass" :aria-hidden="decorative ? 'true' : undefined">
    <img :src="url" :alt="alt" :class="imgClass" @error="failed = true" />
    <slot name="overlay" />
  </div>
  <template v-else-if="shown">
    <img :src="url" :alt="alt" :class="imgClass" @error="failed = true" />
    <slot name="overlay" />
  </template>
  <slot v-else name="fallback" />
</template>
