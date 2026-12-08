<script setup lang="ts">
withDefaults(defineProps<{ src?: string; opacityClass?: string }>(), {
  src: undefined,
  opacityClass: 'opacity-45',
});
</script>

<template>
  <PlayerTvImage :src="src" alt="" :img-class="`size-full object-cover ${opacityClass}`" wrapper-class="pointer-events-none fixed inset-0" decorative>
    <template #overlay>
      <slot />
    </template>
  </PlayerTvImage>
</template>
