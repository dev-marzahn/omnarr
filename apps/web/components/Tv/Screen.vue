<script setup lang="ts">
const { message } = useTvToast();
</script>

<template>
  <div class="relative min-h-screen w-full overflow-hidden bg-slate-950 text-slate-200 select-none px-[6rem] py-[3.375rem]">
    <slot />
    <TvToast :message="message" />
  </div>
</template>
