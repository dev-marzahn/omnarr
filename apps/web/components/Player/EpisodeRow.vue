<script setup lang="ts">
import type { PlayerUnitRow, PlayerWork } from '@omnarr/contracts';

import { downloadsHere } from '~/lib/offline/here';
import { type RowAction, rowActions, rowLine } from '~/lib/offlineLooks';
import { offlineTitleOf } from '~/lib/offlineTitle';
import { playPath, progressOf } from '~/lib/player';
import { episodeFacts } from '~/lib/titleDetails';
import { isPlayable } from '~/lib/viewerStates';

const props = defineProps<{ unit: PlayerUnitRow; work: PlayerWork }>();
const emit = defineEmits<{ askResume: [unit: PlayerUnitRow] }>();
const NuxtLink = resolveComponent('NuxtLink');
const today = useToday();
const setWatched = useSetWatched();
const playable = computed(() => isPlayable(props.unit.state));
const progress = computed(() => progressOf(props.unit.watch, props.unit.durationSeconds));
const title = computed(() => props.unit.title ?? `Episode ${props.unit.episode ?? ''}`);
const facts = computed(() => episodeFacts(props.unit, today.value));
const menuOpen = ref(false);
const offline = downloadsHere() ? useUnitDownload(() => ({ unitId: props.unit.unitId, playable: playable.value, offerWanted: menuOpen.value })) : undefined;
const downloadLine = computed(() => offline && rowLine(offline.view.value, offline.isStarting.value));

const watchedItem = computed(() =>
  props.unit.watch.watched
    ? { label: 'Mark as unwatched', icon: 'i-lucide-circle', onSelect: () => setWatched(props.unit.unitId, false) }
    : { label: 'Mark as watched', icon: 'i-lucide-circle-check', onSelect: () => setWatched(props.unit.unitId, true) },
);
const downloadItems = computed(() => {
  if (!offline || !(offline.view.value || offline.canDownload.value)) return [];
  const { view, offer, isStarting, actions } = offline;
  const select: Record<RowAction['does'], () => Promise<void>> = {
    download: () => actions.download(offlineTitleOf(props.unit, props.work)),
    retry: () => actions.tryAgain(props.unit.unitId),
    leave: () => actions.leave(props.unit.unitId),
  };
  return rowActions(view.value, offer.value, isStarting.value).map(({ does, ...item }) => ({ ...item, onSelect: select[does] }));
});
const menu = computed(() => [...(playable.value ? [watchedItem.value] : []), ...downloadItems.value]);

function playFromStill(event: MouseEvent) {
  if (!playable.value || props.unit.watch.resumeSeconds === null) return;
  event.preventDefault();
  emit('askResume', props.unit);
}
</script>

<template>
  <li :id="`unit-${unit.unitId}`" class="flex scroll-mt-24 gap-3 py-3 sm:gap-4">
    <component
      :is="playable ? NuxtLink : 'div'"
      :to="playable ? playPath(unit.unitId, 0) : undefined"
      :aria-label="playable ? `Play ${title}` : undefined"
      class="relative w-32 shrink-0 self-start sm:w-52"
      @click="playFromStill"
    >
      <Poster :src="unit.stillUrl ?? work.backdropUrl" alt="" kind="still" size="fill" :class="!(playable && unit.stillUrl) && 'opacity-60 grayscale'" />
      <span v-if="progress !== null" class="absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-lg bg-black/40" aria-hidden="true">
        <span class="block h-full bg-white" :style="{ width: `${progress * 100}%` }" />
      </span>
    </component>
    <div class="min-w-0 flex-1 space-y-1">
      <NuxtLink :to="`/watch/${work.workId}/${unit.unitId}`" class="font-semibold text-highlighted hover:underline">
        <span class="font-normal text-muted">{{ unit.episode }}.</span> {{ title }}
      </NuxtLink>
      <p v-if="facts.length > 0" class="text-sm text-muted tabular-nums">{{ facts.join(' · ') }}</p>
      <p v-if="playable && unit.watch.watched" class="flex items-center gap-1 text-sm text-muted"><UIcon name="i-lucide-circle-check" />Watched</p>
      <PlayerStateBadge v-else :state="unit.state" kind="series" />
      <OfflineRowState v-if="downloadLine" :line="downloadLine" />
      <p v-if="unit.overview" class="hidden text-sm text-muted line-clamp-2 sm:block">{{ unit.overview }}</p>
    </div>
    <UDropdownMenu v-if="menu.length > 0" v-model:open="menuOpen" :items="menu" :content="{ align: 'end' }">
      <UButton icon="i-lucide-ellipsis-vertical" color="neutral" variant="ghost" :aria-label="`More for ${title}`" class="self-start" />
    </UDropdownMenu>
  </li>
</template>
