<script setup lang="ts">
defineProps<{
  kind: 'error' | 'empty';
  registerRetry?: (el: Element | ComponentPublicInstance | null) => void;
}>();

const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <div v-if="kind === 'error'" class="flex h-full max-w-[60rem] flex-col items-start justify-center gap-[2rem]">
    <UIcon name="i-lucide-wifi-off" class="size-[4rem] text-red-400" />
    <div class="space-y-[0.75rem]">
      <h2 class="text-[length:var(--tv-text-dialog)] font-bold text-white">The library couldn't be loaded.</h2>
      <p class="text-[length:var(--tv-text-body)] text-slate-400">Check your connection. It loads again on its own once omnarr can be reached.</p>
    </div>
    <button :ref="(el) => registerRetry?.(el)" type="button" class="tv-btn" @click="emit('retry')">
      <UIcon name="i-lucide-refresh-cw" class="size-[2rem]" />
      <span>Try again</span>
    </button>
  </div>

  <div v-else class="flex h-full max-w-[60rem] flex-col items-start justify-center gap-[1.5rem]">
    <UIcon name="i-lucide-clapperboard" class="size-[4rem] text-slate-400" />
    <h2 class="text-[length:var(--tv-text-dialog)] font-bold text-white">Nothing to watch yet.</h2>
    <p class="text-[length:var(--tv-text-body)] text-slate-400">Series and movies show up here as soon as they are ready to play.</p>
  </div>
</template>
