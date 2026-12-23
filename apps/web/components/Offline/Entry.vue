<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { PlayerUnitRow } from '@omnarr/contracts';

import { isReachable } from '~/lib/convexConnection';
import type { OfflineDownload } from '~/lib/offline/downloads';
import { type EntryButton, entryLook, entryMenu, entryNames, isInFinished } from '~/lib/offlineList';
import { viewOf } from '~/lib/offlineLooks';
import { playPath } from '~/lib/player';
import { partlyWatched } from '~/lib/resumeCheck';

const props = defineProps<{ download: OfflineDownload }>();
const emit = defineEmits<{ askResume: [unit: PlayerUnitRow] }>();
const { $convex } = useNuxtApp();
const { usage } = useOffline();
const actions = useOfflineActions();
const watchedItem = useWatchedItem();

const title = computed(() => props.download.title);
const unitId = computed(() => title.value.unitId);
const names = computed(() => entryNames(title.value));

const followsWatch = computed(() => isInFinished(props.download));
const { data: inLibrary, error } = useViewerQuery(api.api.player.unit, () => (followsWatch.value ? { unitId: unitId.value } : 'skip'));
const withWaitingMark = useWithWaitingMark();
const unit = computed(
  () => inLibrary.value && withWaitingMark({ ...inLibrary.value, durationSeconds: inLibrary.value.durationSeconds ?? props.download.durationSeconds }),
);

const isStartingToPlay = ref(false);
const view = computed(() => viewOf(props.download, usage.value));
const look = computed(() => entryLook(view.value, unit.value, isStartingToPlay.value));

const leaving = new AbortController();
onScopeDispose(() => leaving.abort());

async function play() {
  if (isStartingToPlay.value) return;
  isStartingToPlay.value = true;
  const toResume = await partlyWatched({ data: unit, error }, () => isReachable($convex), leaving.signal);
  isStartingToPlay.value = false;
  if (leaving.signal.aborted) return;
  if (toResume) emit('askResume', toResume);
  else await navigateTo(playPath(unitId.value, 0));
}
const playLink = computed(() => ({ href: playPath(unitId.value, 0), onClick: withModifiers(play, ['prevent']) }));

const leave = () => actions.leave(unitId.value);
const press: Record<EntryButton['does'], () => Promise<void>> = {
  downloadAgain: () => actions.download(title.value),
  retry: () => actions.tryAgain(unitId.value),
  leave,
};
const menu = computed(() => entryMenu(title.value, unit.value, watchedItem, leave));
</script>

<template>
  <li tabindex="-1" class="flex scroll-mt-24 scroll-mb-1 gap-3 py-3 focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-primary">
    <component :is="look.playsFrom === 'entry' ? 'a' : 'div'" v-bind="look.playsFrom === 'entry' ? playLink : {}" class="flex min-w-0 flex-1 gap-3">
      <component
        :is="look.playsFrom === 'picture' ? 'a' : 'div'"
        v-bind="look.playsFrom === 'picture' ? { ...playLink, 'aria-label': `Play ${names.spoken}` } : {}"
        class="relative w-32 shrink-0 self-start"
      >
        <Poster :src="download.imageUrl" kind="still" size="fill" :class="look.isGrey && 'opacity-60 grayscale'" />
        <PlayerWatchProgress :progress="look.progress" />
      </component>
      <div class="min-w-0 flex-1 space-y-1 text-sm text-muted tabular-nums">
        <p class="truncate text-base font-semibold text-highlighted"><span v-if="look.playsFrom === 'entry'" class="sr-only">Play </span>{{ names.title }}</p>
        <p v-if="names.detail" class="line-clamp-2">{{ names.detail }}</p>
        <OfflineRowState v-if="look.state" :line="look.state" />
        <UProgress
          v-if="view.bar"
          :model-value="view.bar.percent"
          size="xs"
          color="neutral"
          :get-value-label="() => view.words"
          :class="view.bar.dimmed && 'opacity-50'"
        />
        <p v-if="look.facts">{{ look.facts }}</p>
        <p v-if="look.isWatched" class="flex items-center gap-1"><UIcon name="i-lucide-circle-check" />Watched</p>
        <div v-if="look.buttons.length > 0" class="flex flex-wrap gap-2 pt-1">
          <UButton
            v-for="({ does, label }, index) in look.buttons"
            :key="does"
            :label="label"
            :loading="does === 'downloadAgain' && actions.isStarting(unitId)"
            :aria-label="`${label}: ${names.spoken}`"
            color="neutral"
            :variant="index === 0 ? 'outline' : 'ghost'"
            @click="press[does]()"
          />
        </div>
      </div>
    </component>
    <UDropdownMenu v-if="look.playsFrom === 'entry'" :items="menu" :content="{ align: 'end' }">
      <UButton icon="i-lucide-ellipsis-vertical" color="neutral" variant="ghost" :aria-label="`More for ${names.spoken}`" class="self-start" />
    </UDropdownMenu>
    <UButton
      v-else-if="!view.failed"
      icon="i-lucide-x"
      color="neutral"
      variant="ghost"
      :aria-label="`Cancel download of ${names.spoken}`"
      class="self-start"
      @click="leave"
    />
  </li>
</template>
