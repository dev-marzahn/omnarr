<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitRow } from '@omnarr/contracts';

import { downloadsHere } from '~/lib/offline/here';
import { offlineTitleOf } from '~/lib/offlineTitle';
import { episodeCode, seasonLabel, seasonsOf } from '~/lib/player';
import { decodesHere } from '~/lib/playerDevice';
import { routeId } from '~/lib/routeId';
import { certificationLabel, crewLine, genresLine, titleFacts } from '~/lib/titleDetails';
import { titleBlock } from '~/lib/viewerStates';

definePageMeta({ layout: 'player' });

const route = useRoute();
const isTv = useTv();
const workId = computed(() => routeId<'works'>(route.params.workId));
const { data, error } = useViewerQuery(api.api.player.work, () => (workId.value ? { workId: workId.value } : 'skip'));
const back = useViewerBack();
const withWaitingMark = useWithWaitingMark();

const work = computed(() => (data.value ? { ...data.value, units: data.value.units.map(withWaitingMark) } : undefined));
const isMovie = computed(() => work.value?.kind === 'movie');
const unitOf = (unitId: Id<'units'> | undefined) => work.value?.units.find((unit) => unit.unitId === unitId);
const next = computed(() => unitOf(work.value?.nextUnitId));
const block = computed(() => next.value && titleBlock(next.value.state, work.value?.nextPlayable, decodesHere));
const nextCode = computed(() => (isMovie.value || !next.value || next.value.watch.watched ? undefined : episodeCode(next.value)));
const crew = computed(() => work.value && crewLine(work.value.kind, work.value.details));
const certification = computed(() => work.value && certificationLabel(work.value.details));
const genres = computed(() => work.value && genresLine(work.value.details));

const asked = computed(() => unitOf(routeId<'units'>(route.query.unit)));
const season = ref<number>();
watch(
  [asked, next],
  ([fromQuery, main]) => {
    const unit = fromQuery ?? main;
    if (season.value === undefined && unit) season.value = unit.season ?? 0;
  },
  { immediate: true },
);
watch(
  asked,
  async (unit) => {
    if (!unit) return;
    await nextTick();
    document.getElementById(`unit-${unit.unitId}`)?.scrollIntoView({ block: 'center' });
  },
  { immediate: true },
);
const seasonItems = computed(() => seasonsOf(work.value?.units ?? []).map((value) => ({ value, label: seasonLabel(value) })));
const episodes = computed(() => work.value?.units.filter((unit) => (unit.season ?? 0) === season.value) ?? []);

const heading = useTemplateRef('heading');
const asking = ref<PlayerUnitRow>();
const askOpen = computed({
  get: () => asking.value !== undefined,
  set: (open) => {
    if (!open) asking.value = undefined;
  },
});
</script>

<template>
  <PlayerTvTitle v-if="isTv" v-model:season="season" :work="work" :gone="data === null" :error="error" :back="back" />
  <div v-else>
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
          <Poster :src="work.posterUrl" :alt="work.title" size="fill" class="sm:row-span-4" />
          <div class="space-y-2">
            <h1 ref="heading" tabindex="-1" class="text-[22px] font-bold leading-tight text-highlighted outline-none sm:text-[28px]">{{ work.title }}</h1>
            <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted tabular-nums">
              <span>{{ titleFacts(work).join(' · ') }}</span>
              <UBadge v-if="certification" :label="certification" color="neutral" variant="outline" size="sm" />
            </p>
            <p v-if="genres" class="text-sm text-muted">{{ genres }}</p>
          </div>
          <p v-if="work.overview" class="col-span-2 max-w-2xl text-sm line-clamp-4 sm:col-span-1 sm:line-clamp-3">{{ work.overview }}</p>
          <p v-if="crew" class="col-span-2 text-sm sm:col-span-1">
            <span class="text-muted">{{ crew.label }}</span> <span class="text-highlighted">{{ crew.names }}</span>
          </p>
          <div v-if="next" class="col-span-2 space-y-2 sm:col-span-1">
            <PlayerPlayButtons
              v-if="block?.name === 'play'"
              :unit-id="next.unitId"
              :watch="next.watch"
              :duration-seconds="next.durationSeconds"
              :code="nextCode"
            />
            <PlayerPreparingHere v-else-if="block?.name === 'preparingHere'" />
            <PlayerWaitBlock v-else :state="next.state" :kind="work.kind" :subject="isMovie ? undefined : episodeCode(next)" />
            <OfflineAction
              v-if="isMovie && downloadsHere()"
              :title="offlineTitleOf(next, work)"
              :playable="block?.name === 'play'"
              @emptied="heading?.focus()"
            />
            <PlayerWatchedToggle v-if="isMovie && block?.name !== 'state'" :unit-id="next.unitId" :watched="next.watch.watched" />
          </div>
        </div>
      </PlayerHero>

      <section v-if="!isMovie" class="pt-4">
        <p v-if="work.units.length === 0" class="py-6 text-sm text-muted">No episodes yet.</p>
        <template v-else>
          <div class="flex items-center justify-between gap-3">
            <USelect v-model="season" :items="seasonItems" aria-label="Season" class="w-48" />
            <span class="text-sm text-muted">{{ episodes.length }} {{ episodes.length === 1 ? 'episode' : 'episodes' }}</span>
          </div>
          <ul class="divide-y divide-default">
            <PlayerEpisodeRow v-for="unit in episodes" :key="unit.unitId" :unit="unit" :work="work" @ask-resume="asking = $event" />
          </ul>
          <PlayerResumeModal v-model:open="askOpen" :unit="asking" />
        </template>
      </section>
      <PlayerCast :cast="work.details.cast" class="pt-6" />
    </template>
  </div>
</template>
