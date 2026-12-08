<script setup lang="ts">
import { clock } from '~/lib/player';
import type { PlayerScreen } from '~/lib/playerSession';

const props = defineProps<{
  screen: PlayerScreen;
  currentTime: number;
  tv?: boolean;
}>();

const headingClass = computed(() => (props.tv ? 'text-[length:var(--tv-text-dialog)] font-bold text-white' : 'text-xl font-semibold'));
const bodyClass = computed(() => (props.tv ? 'text-[length:var(--tv-text-body)] text-slate-300' : 'text-sm text-white/80'));
const iconClass = computed(() => (props.tv ? 'mx-auto size-[4rem] text-slate-300' : 'size-8 text-white/80'));
</script>

<template>
  <template v-if="screen === 'dropped'">
    <p :class="headingClass">The connection dropped.</p>
    <p :class="bodyClass">Playback goes on from {{ clock(currentTime) }} once it's back.</p>
  </template>
  <template v-else-if="screen === 'preparing'">
    <UIcon name="i-lucide-hourglass" :class="iconClass" />
    <p :class="headingClass">Preparing for this device</p>
    <p :class="bodyClass">It can be played here once it's ready. Your place is kept.</p>
  </template>
  <template v-else-if="screen === 'notSetUp'">
    <p :class="headingClass">Playing here isn't set up yet.</p>
    <p :class="bodyClass">Ask the admin to finish setting up omnarr's Player.</p>
  </template>
  <template v-else>
    <p :class="headingClass">This can't be played right now.</p>
    <p :class="bodyClass">Your place is kept for next time.</p>
  </template>
</template>
