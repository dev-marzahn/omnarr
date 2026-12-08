<script setup lang="ts">
defineProps<{ message: string | null }>();
</script>

<template>
  <Transition
    enter-active-class="transition duration-200 ease-out motion-reduce:transition-none"
    enter-from-class="opacity-0 translate-y-[-0.5rem]"
    leave-active-class="transition duration-150 ease-in motion-reduce:transition-none"
    leave-to-class="opacity-0"
  >
    <div
      v-if="message"
      role="status"
      aria-live="polite"
      class="fixed top-[3.375rem] right-[6rem] z-50 max-w-[44rem] rounded-[0.75rem] border border-slate-700 bg-slate-800/95 px-[2rem] py-[1.25rem] text-[1.5rem] leading-snug text-white shadow-2xl"
    >
      {{ message }}
    </div>
  </Transition>
</template>
