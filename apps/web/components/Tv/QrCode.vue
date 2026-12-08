<script setup lang="ts">
import { encodeQr } from '~/lib/tvQr';

const props = defineProps<{ value: string }>();
const qr = computed(() => encodeQr(props.value));
</script>

<template>
  <div class="w-[32.5rem] h-[32.5rem] rounded-[1rem] bg-white p-[2.5rem] flex items-center justify-center shadow-2xl">
    <svg
      class="w-[27.5rem] h-[27.5rem]"
      :viewBox="`0 0 ${qr.size} ${qr.size}`"
      shape-rendering="crispEdges"
      role="img"
      aria-label="QR code to sign in on your phone"
    >
      <path :d="qr.path" fill="#000000" />
    </svg>
  </div>
</template>
