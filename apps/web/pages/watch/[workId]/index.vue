<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { PlayerUnitRow } from '@omnarr/contracts';

import { episodeCode, seasonLabel, seasonsOf, workMeta } from '~/lib/player';
import { routeId } from '~/lib/routeId';

definePageMeta({ layout: 'player' });

const route = useRoute();
const workId = computed(() => routeId<'works'>(route.params.workId));
const { data, error } = useViewerQuery(api.api.player.work, () => (workId.value ? { workId: workId.value } : 'skip'));
const lastLibraryQuery = useLastLibraryQuery();
const back = computed(() => ({ label: 'Library', to: { path: '/watch', query: lastLibraryQuery.value } }));

const work = computed(() => data.value ?? undefined);
const isMovie = computed(() => work.value?.kind === 'movie');
const next = computed(() => work.value?.units.find((unit) => unit.unitId === work.value?.nextUnitId));
const season = ref<number>();
watch(
  next,
  (unit) => {
    if (season.value === undefined && unit) season.value = unit.season ?? 0;
  },
  { immediate: true },
);
const seasonItems = computed(() => seasonsOf(work.value?.units ?? []).map((value) => ({ value, label: seasonLabel(value) })));
const episodes = computed(() => work.value?.units.filter((unit) => (unit.season ?? 0) === season.value) ?? []);

const asking = ref<PlayerUnitRow>();
const askOpen = computed({
  get: () => asking.value !== undefined,
  set: (open) => {
    if (!open) asking.value = undefined;
  },
});
</script>

<template>
  <div>
    <UEmpty
      v-if="error"
      icon="i-lucide-wifi-off"
      title="This couldn't be loaded."
      description="Check your connection. The page loads again on its own once omnarr can be reached."
    />
    <PlayerGone v-else-if="data === null" />
    <div v-else-if="!work" class="space-y-4">
      <USkeleton class="h-6 w-24" />
      <div class="flex gap-4">
        <USkeleton class="aspect-[2/3] w-[92px] rounded-lg sm:w-[132px]" />
        <div class="flex-1 space-y-2">
          <USkeleton class="h-7 w-2/3" />
          <USkeleton class="h-4 w-1/3" />
        </div>
      </div>
      <USkeleton class="h-11 w-full max-w-md" />
    </div>
    <template v-else>
      <PlayerHero :back="back" :backdrop-url="work.backdropUrl">
        <div class="grid grid-cols-[92px_minmax(0,1fr)] gap-x-4 gap-y-3 sm:grid-cols-[132px_minmax(0,1fr)] sm:gap-x-6">
          <Poster :src="work.posterUrl" :alt="work.title" size="fill" class="sm:row-span-3" />
          <div class="space-y-2">
            <h1 class="text-[22px] font-bold leading-tight text-highlighted sm:text-[28px]">{{ work.title }}</h1>
            <p class="flex flex-wrap gap-x-3 text-sm text-muted tabular-nums">
              <span v-for="part in workMeta(work)" :key="part">{{ part }}</span>
            </p>
          </div>
          <p v-if="work.overview" class="col-span-2 max-w-2xl text-sm line-clamp-4 sm:col-span-1 sm:line-clamp-3">{{ work.overview }}</p>
          <div v-if="next" class="col-span-2 space-y-2 sm:col-span-1">
            <PlayerPlayButtons
              :unit-id="next.unitId"
              :watch="next.watch"
              :duration-seconds="next.durationSeconds"
              :playable="work.nextPlayable"
              :code="isMovie ? undefined : episodeCode(next)"
            />
            <PlayerWatchedToggle v-if="isMovie" :unit-id="next.unitId" :watched="next.watch.watched" />
          </div>
        </div>
      </PlayerHero>

      <section v-if="!isMovie" class="pt-4">
        <div class="flex items-center justify-between gap-3">
          <USelect v-model="season" :items="seasonItems" aria-label="Season" class="w-48" />
          <span class="text-sm text-muted">{{ episodes.length }} {{ episodes.length === 1 ? 'episode' : 'episodes' }}</span>
        </div>
        <ul class="divide-y divide-default">
          <PlayerEpisodeRow v-for="unit in episodes" :key="unit.unitId" :unit="unit" :work-id="work.workId" @ask-resume="asking = $event" />
        </ul>
        <PlayerResumeModal v-model:open="askOpen" :unit="asking" />
      </section>
    </template>
  </div>
</template>
