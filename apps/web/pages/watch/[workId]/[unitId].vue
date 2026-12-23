<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { downloadsHere } from '~/lib/offline/here';
import { episodeCode, neighbours, runtime } from '~/lib/player';
import { decodesHere } from '~/lib/playerDevice';
import { routeId } from '~/lib/routeId';
import { shortDate } from '~/lib/viewerDates';
import { titleBlock } from '~/lib/viewerStates';

definePageMeta({ layout: 'player' });

const route = useRoute();
const isTv = useTv();
const workId = computed(() => routeId<'works'>(route.params.workId));
const unitId = computed(() => routeId<'units'>(route.params.unitId));
const withWaitingMark = useWithWaitingMark();
const { data: inLibrary, error: unitError } = useViewerQuery(api.api.player.unit, () => (unitId.value ? { unitId: unitId.value } : 'skip'));
const { data: work, error: workError } = useViewerQuery(api.api.player.work, () => (workId.value ? { workId: workId.value } : 'skip'));

const unit = computed(() => inLibrary.value && withWaitingMark(inLibrary.value));
const error = computed(() => unitError.value ?? workError.value);
const seriesTitle = computed(() => unit.value?.work.title ?? work.value?.title ?? 'the series');
const back = computed(() => ({ label: seriesTitle.value, to: `/watch/${workId.value}` }));
const around = computed(() => neighbours(work.value?.units ?? [], unitId.value));
const today = useToday();
const loaded = computed(() => unit.value ?? undefined);
const kicker = computed(() => loaded.value && episodeCode(loaded.value));
const facts = computed(() =>
  loaded.value
    ? [
        loaded.value.airDate && shortDate(loaded.value.airDate, today.value),
        loaded.value.durationSeconds === null ? undefined : runtime(loaded.value.durationSeconds),
      ].filter((part) => part !== undefined)
    : [],
);
const block = computed(() => loaded.value && titleBlock(loaded.value.state, loaded.value.playable, decodesHere));
const title = computed(() => loaded.value?.title ?? `Episode ${loaded.value?.episode ?? ''}`);
const heading = useTemplateRef('heading');
const shortLink = (episode?: number) => `Episode ${episode ?? ''}`;
const longLink = (episode?: number, name?: string) => (name ? `E${episode ?? ''} · ${name}` : shortLink(episode));
</script>

<template>
  <PlayerTvEpisode
    v-if="isTv && workId"
    :work-id="workId"
    :unit="loaded"
    :gone="work === null || unit === null"
    :error="error"
    :back-to="back.to"
    :previous="around.previous"
    :next="around.next"
  />
  <div v-else>
    <template v-if="error">
      <UButton :to="back.to" icon="i-lucide-chevron-left" :label="back.label" color="neutral" variant="link" class="-ms-2.5 mb-4" />
      <UEmpty
        icon="i-lucide-wifi-off"
        title="This episode couldn't be loaded."
        description="Check your connection. The page loads again on its own once omnarr can be reached."
      />
    </template>
    <PlayerGone v-else-if="work === null" />
    <PlayerGone
      v-else-if="unit === null"
      title="This episode isn't in the library anymore."
      :description="`It may come back later. The rest of ${seriesTitle} is still here.`"
      :back="{ label: `Back to ${seriesTitle}`, to: back.to }"
    />
    <div v-else-if="!unit" class="space-y-4">
      <USkeleton class="h-6 w-24" />
      <USkeleton class="aspect-video w-full rounded-lg sm:w-80" />
      <USkeleton class="h-7 w-2/3" />
      <USkeleton class="h-11 w-full max-w-md" />
    </div>
    <template v-else>
      <PlayerHero :back="back" :backdrop-url="unit.work.backdropUrl">
        <div class="flex flex-col gap-4 sm:flex-row sm:gap-6">
          <Poster
            :src="unit.stillUrl ?? unit.work.backdropUrl"
            :alt="title"
            kind="still"
            size="fill"
            class="sm:w-80"
            :class="!(unit.playable && unit.stillUrl) && 'opacity-60 grayscale'"
          />
          <div class="min-w-0 flex-1 space-y-2">
            <p class="text-sm text-muted">{{ kicker }}</p>
            <h1 ref="heading" tabindex="-1" class="text-xl font-bold leading-tight text-highlighted outline-none sm:text-2xl">{{ title }}</h1>
            <p v-if="facts.length > 0" class="text-sm text-muted tabular-nums">{{ facts.join(' · ') }}</p>
            <p v-if="unit.overview" class="max-w-2xl text-sm">{{ unit.overview }}</p>
            <PlayerPlayButtons v-if="block?.name === 'play'" :unit-id="unit.unitId" :watch="unit.watch" :duration-seconds="unit.durationSeconds" />
            <PlayerPreparingHere v-else-if="block?.name === 'preparingHere'" />
            <PlayerWaitBlock v-else :state="unit.state" :kind="unit.work.kind" />
            <OfflineAction v-if="downloadsHere()" :title="unit" :playable="block?.name === 'play'" @emptied="heading?.focus()" />
            <PlayerWatchedToggle v-if="block?.name !== 'state'" :unit-id="unit.unitId" :watched="unit.watch.watched" />
          </div>
        </div>
      </PlayerHero>
      <nav class="flex justify-between gap-3 pt-4" aria-label="Episodes">
        <UButton
          v-if="around.previous"
          :to="`/watch/${workId}/${around.previous.unitId}`"
          icon="i-lucide-chevron-left"
          color="neutral"
          variant="ghost"
          class="min-w-0"
        >
          <span class="truncate sm:hidden">{{ shortLink(around.previous.episode) }}</span>
          <span class="hidden truncate sm:inline">{{ longLink(around.previous.episode, around.previous.title) }}</span>
        </UButton>
        <span v-else />
        <UButton
          v-if="around.next"
          :to="`/watch/${workId}/${around.next.unitId}`"
          trailing-icon="i-lucide-chevron-right"
          color="neutral"
          variant="ghost"
          class="min-w-0"
        >
          <span class="truncate sm:hidden">{{ shortLink(around.next.episode) }}</span>
          <span class="hidden truncate sm:inline">{{ longLink(around.next.episode, around.next.title) }}</span>
        </UButton>
      </nav>
    </template>
  </div>
</template>
