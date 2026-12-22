<script setup lang="ts">
const takesNoPress = (leaving: Element) => leaving.toggleAttribute('inert', true);
</script>

<template>
  <Transition
    appear
    enter-from-class="opacity-0"
    leave-to-class="opacity-0"
    enter-active-class="transition-opacity duration-200 ease-out motion-reduce:transition-none"
    leave-active-class="transition-opacity duration-150 ease-in motion-reduce:transition-none"
    @before-leave="takesNoPress"
  >
    <slot />
  </Transition>
</template>
