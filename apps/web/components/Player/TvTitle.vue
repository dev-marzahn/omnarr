<script setup lang="ts">
import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitRow, PlayerWorkDetail } from '@omnarr/contracts';

import { type FocusZone, zoneTarget } from '~/lib/focus';
import { episodeCode, playActions, playPath, progressOf, runtime, seasonLabel, seasonsOf, timeLeft } from '~/lib/player';
import { decodesHere } from '~/lib/playerDevice';
import { castCharacter, certificationLabel, genresLine, titleFacts } from '~/lib/titleDetails';
import type { ViewerBack } from '~/lib/viewerRoutes';
import { isPlayable, titleBlock } from '~/lib/viewerStates';

const props = defineProps<{
  work: PlayerWorkDetail | undefined;
  gone: boolean;
  error: Error | undefined;
  back: ViewerBack;
}>();

const season = defineModel<number | undefined>('season', { required: true });

const setWatched = useSetWatched();
const routeMemory = useTvFocusMemory();
const container = ref<HTMLElement | null>(null);
const sectionEls = new Map<string, HTMLElement>();
const savingWatched = ref(false);

const isMovie = computed(() => props.work?.kind === 'movie');
const next = computed(() => props.work?.units.find((u) => u.unitId === props.work?.nextUnitId));
const block = computed(() => next.value && titleBlock(next.value.state, props.work?.nextPlayable, decodesHere));
const nextCode = computed(() => (isMovie.value || !next.value || next.value.watch.watched ? undefined : episodeCode(next.value)));
const actions = computed(() => (next.value ? playActions(next.value.watch, nextCode.value) : undefined));
const progress = computed(() => (next.value ? progressOf(next.value.watch, next.value.durationSeconds) : null));
const left = computed(() =>
  next.value ? [nextCode.value, timeLeft(next.value.watch, next.value.durationSeconds)].filter((part) => part !== undefined).join(' · ') : '',
);
const certification = computed(() => props.work && certificationLabel(props.work.details));
const genres = computed(() => props.work && genresLine(props.work.details));

const seasonItems = computed(() => seasonsOf(props.work?.units ?? []).map((value) => ({ value, label: seasonLabel(value) })));
const episodes = computed(() => props.work?.units.filter((unit) => (unit.season ?? 0) === season.value) ?? []);
const cast = computed(() => props.work?.details.cast ?? []);

const focusedEpisodeId = ref<string>();
const activeEpisode = computed<PlayerUnitRow | undefined>(() => episodes.value.find((ep) => ep.unitId === focusedEpisodeId.value) ?? episodes.value[0]);

const canPlayMain = computed(() => Boolean(next.value && block.value?.name === 'play' && actions.value));
const canStartOver = computed(() => Boolean(canPlayMain.value && actions.value?.startOver));
const canToggleWatched = computed(() => Boolean(next.value && block.value?.name !== 'state'));

const zones = computed<FocusZone[]>(() => {
  if (props.error || props.gone) return [{ id: 'fallback', orientation: 'horizontal', items: [{ id: 'back' }] }];
  if (!props.work) return [];
  const list: FocusZone[] = [];

  const actionItems: { id: string }[] = [];
  if (canPlayMain.value) actionItems.push({ id: 'main' });
  if (canStartOver.value) actionItems.push({ id: 'startOver' });
  if (canToggleWatched.value) actionItems.push({ id: 'watched' });
  if (actionItems.length > 0) list.push({ id: 'actions', orientation: 'horizontal', items: actionItems });

  if (!isMovie.value && seasonItems.value.length > 0) {
    list.push({
      id: 'seasons',
      orientation: 'horizontal',
      items: seasonItems.value.map((item) => ({ id: String(item.value) })),
    });
  }
  if (!isMovie.value && episodes.value.length > 0) {
    list.push({
      id: 'episodes',
      orientation: 'horizontal',
      items: episodes.value.map((ep) => ({ id: ep.unitId })),
    });
  }
  if (cast.value.length > 0) {
    list.push({
      id: 'cast',
      orientation: 'horizontal',
      items: cast.value.map((member, index) => ({ id: `${index}-${member.name}` })),
    });
  }
  return list;
});

function setSectionEl(id: string, el: Element | ComponentPublicInstance | null) {
  if (el instanceof HTMLElement) sectionEls.set(id, el);
  else sectionEls.delete(id);
}

async function toggleWatched() {
  if (!next.value || savingWatched.value) return;
  savingWatched.value = true;
  await setWatched(next.value.unitId as Id<'units'>, !next.value.watch.watched);
  savingWatched.value = false;
}

function openEpisode(ep: PlayerUnitRow) {
  if (!props.work) return;
  routeMemory.value = { ...routeMemory.value, [`/watch/${props.work.workId}`]: { zoneId: 'episodes', itemId: ep.unitId } };
  if (isPlayable(ep.state)) {
    void navigateTo(playPath(ep.unitId, ep.watch.resumeSeconds ?? 0));
  } else {
    void navigateTo(`/watch/${props.work.workId}/${ep.unitId}`);
  }
}

function openPlay(at: number) {
  if (!props.work || !next.value) return;
  routeMemory.value = { ...routeMemory.value, [`/watch/${props.work.workId}`]: { zoneId: 'actions', itemId: 'main' } };
  void navigateTo(playPath(next.value.unitId, at));
}

const scope = useFocusScope({
  active: computed(() => zones.value.length > 0),
  zones,
  container,
  initial: () => {
    if (props.error || props.gone) return { zoneId: 'fallback', itemId: 'back' };
    const key = props.work ? `/watch/${props.work.workId}` : undefined;
    if (key && routeMemory.value[key]) return routeMemory.value[key];
    const firstZone = zones.value[0];
    const firstItem = firstZone?.items[0];
    return firstZone && firstItem ? { zoneId: firstZone.id, itemId: firstItem.id } : undefined;
  },
  onEdge(zoneId, _itemId, direction) {
    const order = zones.value.map((z) => z.id);
    const idx = order.indexOf(zoneId);
    if (idx === -1) return undefined;
    if (direction === 'down' && idx < order.length - 1) {
      const targetZone = zones.value[idx + 1]!;
      const explicit = zoneId === 'seasons' && targetZone.id === 'episodes' ? next.value?.unitId : undefined;
      return zoneTarget(targetZone, scope.memory.value, explicit);
    }
    if (direction === 'up' && idx > 0) {
      const targetZone = zones.value[idx - 1]!;
      const explicit = targetZone.id === 'seasons' && season.value !== undefined ? String(season.value) : undefined;
      return zoneTarget(targetZone, scope.memory.value, explicit);
    }
    return undefined;
  },
  onSelect(zoneId, itemId) {
    if (zoneId === 'fallback' && itemId === 'back') {
      void navigateTo(props.back.to);
      return true;
    }
    if (zoneId === 'actions') {
      if (itemId === 'main' && actions.value) openPlay(actions.value.main.at);
      else if (itemId === 'startOver' && actions.value?.startOver) openPlay(actions.value.startOver.at);
      else if (itemId === 'watched') void toggleWatched();
      return true;
    }
    if (zoneId === 'seasons') return true;
    if (zoneId === 'episodes') {
      const ep = episodes.value.find((candidate) => candidate.unitId === itemId);
      if (ep) openEpisode(ep);
      return true;
    }
    return true;
  },
  onBack() {
    void navigateTo(props.back.to);
    return true;
  },
  onFocusChange(zoneId, itemId, el) {
    if (zoneId === 'seasons') {
      const nextSeason = Number(itemId);
      if (!Number.isNaN(nextSeason) && season.value !== nextSeason) season.value = nextSeason;
    }
    if (zoneId === 'episodes') focusedEpisodeId.value = itemId;
    const section = sectionEls.get(zoneId);
    if (section) scrollTvElementIntoView(section, zoneId === 'actions' ? 'start' : 'nearest', 'nearest');
    scrollTvElementIntoView(el, 'nearest', 'nearest');
  },
});
</script>

<template>
  <div ref="container" class="relative h-full w-full overflow-hidden bg-slate-950" data-tv-screen="title">
    <PlayerTvBackdrop :src="work?.backdropUrl">
      <div class="absolute inset-0 bg-gradient-to-r from-slate-950 via-slate-950/75 to-transparent" />
      <div class="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/55 to-transparent" />
    </PlayerTvBackdrop>

    <div class="relative z-10 h-full py-[var(--tv-safe-y)]">
      <div class="tv-no-scrollbar h-full overflow-y-auto px-[var(--tv-safe-x)]">
        <div v-if="error" class="flex h-full max-w-[60rem] flex-col items-start justify-center gap-[2rem]">
          <UIcon name="i-lucide-wifi-off" class="size-[4rem] text-red-400" />
          <h1 class="text-[length:var(--tv-text-dialog)] font-bold text-white">This couldn't be loaded.</h1>
          <p class="text-[length:var(--tv-text-body)] text-slate-400">Check your connection. The page loads again on its own once omnarr can be reached.</p>
          <button :ref="(el) => scope.register('fallback', 'back', el)" type="button" class="tv-btn" @click="navigateTo(back.to)">
            <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
            <span>Back</span>
          </button>
        </div>

        <div v-else-if="gone" class="flex h-full max-w-[60rem] flex-col items-start justify-center gap-[2rem]">
          <h1 class="text-[length:var(--tv-text-dialog)] font-bold text-white">This title isn't in the library anymore.</h1>
          <button :ref="(el) => scope.register('fallback', 'back', el)" type="button" class="tv-btn" @click="navigateTo(back.to)">
            <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
            <span>Back</span>
          </button>
        </div>

        <div v-else-if="!work" class="space-y-[2rem] pt-[4rem]" aria-busy="true">
          <div class="h-[5rem] w-[36rem] animate-pulse rounded-xl bg-slate-800" />
          <div class="h-[1.75rem] w-[24rem] animate-pulse rounded-lg bg-slate-800" />
          <div class="h-[6rem] w-[56rem] animate-pulse rounded-lg bg-slate-800" />
          <div class="h-[4.5rem] w-[20rem] animate-pulse rounded-xl bg-slate-800" />
        </div>

        <div v-else class="space-y-[3.5rem] pb-[8rem]">
          <section :ref="(el) => setSectionEl('actions', el)" class="max-w-[65rem] space-y-[1.5rem] pt-[2rem]">
            <h1 class="text-[length:var(--tv-text-title)] font-bold leading-[1.08] text-white">{{ work.title }}</h1>

            <div class="flex flex-wrap items-center gap-[1rem] text-[length:var(--tv-text-min)] text-slate-300 tabular-nums">
              <span>{{ titleFacts(work).join(' · ') }}</span>
              <span v-if="certification" class="rounded-md border border-slate-500 px-[0.625rem] py-[0.125rem] text-[length:var(--tv-text-min)] font-semibold">
                {{ certification }}
              </span>
            </div>

            <p v-if="genres" class="text-[length:var(--tv-text-min)] text-slate-400">{{ genres }}</p>

            <p v-if="work.overview" class="line-clamp-3 text-[length:var(--tv-text-body)] leading-relaxed text-slate-200">{{ work.overview }}</p>

            <div v-if="next" class="space-y-[1.25rem] pt-[0.5rem]">
              <div class="flex flex-wrap items-center gap-[1.25rem]">
                <template v-if="canPlayMain && actions">
                  <button :ref="(el) => scope.register('actions', 'main', el)" type="button" class="tv-btn" @click="openPlay(actions.main.at)">
                    <UIcon :name="actions.main.icon" class="size-[2rem]" />
                    <span>{{ actions.main.label }}</span>
                  </button>
                  <button
                    v-if="actions.startOver"
                    :ref="(el) => scope.register('actions', 'startOver', el)"
                    type="button"
                    class="tv-btn"
                    @click="openPlay(actions.startOver.at)"
                  >
                    <UIcon :name="actions.startOver.icon" class="size-[2rem]" />
                    <span>{{ actions.startOver.label }}</span>
                  </button>
                </template>
                <div v-else-if="block?.name === 'preparingHere'" class="max-w-[44rem]">
                  <PlayerPreparingHere />
                </div>
                <div v-else class="max-w-[44rem]">
                  <PlayerWaitBlock :state="next.state" :kind="work.kind" :subject="isMovie ? undefined : episodeCode(next)" />
                </div>

                <button
                  v-if="canToggleWatched"
                  :ref="(el) => scope.register('actions', 'watched', el)"
                  type="button"
                  class="tv-btn tv-btn-icon"
                  :aria-pressed="next.watch.watched"
                  :aria-label="next.watch.watched ? 'Watched' : 'Mark as watched'"
                  @click="toggleWatched"
                >
                  <UIcon :name="next.watch.watched ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="size-[2rem]" />
                </button>
              </div>

              <div v-if="progress !== null" class="flex max-w-[36rem] items-center gap-[1rem] text-[length:var(--tv-text-min)] text-slate-300">
                <div class="h-[0.5rem] flex-1 overflow-hidden rounded-full bg-white/20">
                  <div class="h-full bg-white" :style="{ width: `${progress * 100}%` }" />
                </div>
                <span class="shrink-0 tabular-nums">{{ left }}</span>
              </div>
            </div>
          </section>

          <section v-if="!isMovie && seasonItems.length > 0" :ref="(el) => setSectionEl('seasons', el)" class="space-y-[2rem]">
            <div class="flex items-center justify-between gap-[1.5rem]">
              <div class="tv-no-scrollbar -mx-[0.75rem] flex items-center gap-[1.25rem] overflow-x-auto px-[0.75rem] py-[0.5rem]">
                <button
                  v-for="item in seasonItems"
                  :key="item.value"
                  :ref="(el) => scope.register('seasons', String(item.value), el)"
                  type="button"
                  class="tv-btn shrink-0"
                  :data-active="season === item.value"
                  :aria-pressed="season === item.value"
                  @click="season = item.value"
                >
                  {{ item.label }}
                </button>
              </div>
              <span class="shrink-0 text-[length:var(--tv-text-min)] text-slate-400">
                {{ episodes.length }} {{ episodes.length === 1 ? 'episode' : 'episodes' }}
              </span>
            </div>

            <div
              v-if="episodes.length > 0"
              :ref="(el) => setSectionEl('episodes', el)"
              class="tv-no-scrollbar -mx-[1.5rem] -my-[1.5rem] flex gap-[2rem] overflow-x-auto px-[1.5rem] py-[1.5rem]"
            >
              <button
                v-for="ep in episodes"
                :key="ep.unitId"
                :ref="(el) => scope.register('episodes', ep.unitId, el)"
                type="button"
                class="tv-card flex w-[25rem] shrink-0 flex-col gap-[0.75rem] text-left"
                @click="openEpisode(ep)"
              >
                <div class="tv-card-media relative h-[14.0625rem] w-[25rem] overflow-hidden rounded-2xl bg-slate-900">
                  <Poster
                    :src="ep.stillUrl ?? work.backdropUrl"
                    :alt="ep.title ?? episodeCode(ep)"
                    kind="still"
                    size="fill"
                    :class="isPlayable(ep.state) && ep.stillUrl ? '' : 'opacity-60 grayscale'"
                  />
                  <span v-if="!isPlayable(ep.state)" class="absolute bottom-[0.75rem] left-[0.75rem]">
                    <PlayerStateBadge :state="ep.state" :kind="work.kind" on-image />
                  </span>
                  <span
                    v-if="progressOf(ep.watch, ep.durationSeconds) !== null"
                    class="absolute inset-x-0 bottom-0 h-[0.375rem] bg-black/50"
                    aria-hidden="true"
                  >
                    <span class="block h-full bg-white" :style="{ width: `${(progressOf(ep.watch, ep.durationSeconds) ?? 0) * 100}%` }" />
                  </span>
                </div>
                <div class="min-w-0 space-y-[0.25rem]">
                  <p class="tv-card-title truncate text-[length:var(--tv-text-body)] font-semibold text-slate-300">
                    E{{ ep.episode ?? '' }}{{ ep.title ? ` · ${ep.title}` : '' }}
                  </p>
                  <p v-if="ep.durationSeconds !== null" class="text-[length:var(--tv-text-min)] text-slate-400 tabular-nums">
                    {{ runtime(ep.durationSeconds) }}
                  </p>
                </div>
              </button>
            </div>

            <div v-if="activeEpisode" class="max-w-[65rem] space-y-[0.5rem]">
              <p class="text-[length:var(--tv-text-row)] font-semibold text-white">
                {{ episodeCode(activeEpisode) }}{{ activeEpisode.title ? ` · ${activeEpisode.title}` : '' }}
              </p>
              <p v-if="activeEpisode.overview" class="line-clamp-3 text-[length:var(--tv-text-min)] text-slate-300">
                {{ activeEpisode.overview }}
              </p>
            </div>
          </section>

          <section v-if="cast.length > 0" :ref="(el) => setSectionEl('cast', el)" class="space-y-[1.5rem]">
            <h2 class="text-[length:var(--tv-text-row)] font-semibold text-white">Cast</h2>
            <div class="tv-no-scrollbar -mx-[1rem] -my-[1.25rem] flex gap-[2.5rem] overflow-x-auto px-[1rem] py-[1.25rem]">
              <button
                v-for="(member, index) in cast"
                :key="`${index}-${member.name}`"
                :ref="(el) => scope.register('cast', `${index}-${member.name}`, el)"
                type="button"
                class="tv-tile flex w-[12rem] shrink-0 flex-col items-center gap-[1rem] text-center"
              >
                <div class="tv-tile-ring size-[10rem] overflow-hidden rounded-full bg-slate-800">
                  <PlayerTvImage :src="member.photoUrl" :alt="member.name">
                    <template #fallback>
                      <div class="grid size-full place-items-center text-[length:var(--tv-text-player)] font-semibold text-slate-400">
                        {{ member.name.slice(0, 1) }}
                      </div>
                    </template>
                  </PlayerTvImage>
                </div>
                <div class="w-full min-w-0 space-y-[0.25rem]">
                  <p class="truncate text-[length:var(--tv-text-body)] font-semibold text-white">{{ member.name }}</p>
                  <p v-if="member.character" class="truncate text-[length:var(--tv-text-min)] text-slate-400">
                    {{ castCharacter(member.character) }}
                  </p>
                </div>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  </div>
</template>
