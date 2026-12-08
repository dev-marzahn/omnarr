<script setup lang="ts">
import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitDetail, PlayerUnitRow } from '@omnarr/contracts';

import type { FocusZone } from '~/lib/focus';
import { mediaUrl } from '~/lib/media';
import { episodeCode, playActions, playPath, runtime } from '~/lib/player';
import { decodesHere } from '~/lib/playerDevice';
import { shortDate } from '~/lib/viewerDates';
import { titleBlock } from '~/lib/viewerStates';

const props = defineProps<{
  workId: string;
  unit: PlayerUnitDetail | undefined;
  gone: boolean;
  error: Error | undefined;
  backTo: string;
  previous: PlayerUnitRow | undefined;
  next: PlayerUnitRow | undefined;
}>();

const setWatched = useSetWatched();
const { convex } = useUrls();
const today = useToday();
const container = ref<HTMLElement | null>(null);
const savingWatched = ref(false);

const block = computed(() => props.unit && titleBlock(props.unit.state, props.unit.playable, decodesHere));
const actions = computed(() => (props.unit ? playActions(props.unit.watch) : undefined));
const canPlayMain = computed(() => Boolean(props.unit && block.value?.name === 'play' && actions.value));
const canToggleWatched = computed(() => Boolean(props.unit && block.value?.name !== 'state'));

const facts = computed(() =>
  props.unit
    ? [
        props.unit.airDate && shortDate(props.unit.airDate, today.value),
        props.unit.durationSeconds === null ? undefined : runtime(props.unit.durationSeconds),
      ].filter((part) => part !== undefined)
    : [],
);

const zones = computed<FocusZone[]>(() => {
  if (props.error || props.gone) return [{ id: 'fallback', orientation: 'horizontal', items: [{ id: 'back' }] }];
  if (!props.unit) return [];
  const items: { id: string }[] = [];
  if (canPlayMain.value) items.push({ id: 'main' });
  if (canPlayMain.value && actions.value?.startOver) items.push({ id: 'startOver' });
  if (canToggleWatched.value) items.push({ id: 'watched' });
  if (props.previous) items.push({ id: 'previous' });
  if (props.next) items.push({ id: 'next' });
  items.push({ id: 'back' });
  return [{ id: 'actions', orientation: 'horizontal', items }];
});

async function toggleWatched() {
  if (!props.unit || savingWatched.value) return;
  savingWatched.value = true;
  await setWatched(props.unit.unitId as Id<'units'>, !props.unit.watch.watched);
  savingWatched.value = false;
}

const scope = useFocusScope({
  active: computed(() => zones.value.length > 0),
  zones,
  container,
  onSelect(zoneId, itemId) {
    if (zoneId === 'fallback' || itemId === 'back') {
      void navigateTo(props.backTo);
      return true;
    }
    if (itemId === 'main' && props.unit && actions.value) void navigateTo(playPath(props.unit.unitId, actions.value.main.at));
    else if (itemId === 'startOver' && props.unit && actions.value?.startOver) void navigateTo(playPath(props.unit.unitId, actions.value.startOver.at));
    else if (itemId === 'watched') void toggleWatched();
    else if (itemId === 'previous' && props.previous) void navigateTo(`/watch/${props.workId}/${props.previous.unitId}`);
    else if (itemId === 'next' && props.next) void navigateTo(`/watch/${props.workId}/${props.next.unitId}`);
    return true;
  },
  onBack() {
    void navigateTo(props.backTo);
    return true;
  },
});
</script>

<template>
  <div ref="container" class="relative h-full w-full overflow-hidden bg-slate-950 px-[var(--tv-safe-x)] py-[var(--tv-safe-y)]" data-tv-screen="episode">
    <div v-if="unit?.work.backdropUrl" class="pointer-events-none fixed inset-0" aria-hidden="true">
      <img :src="mediaUrl(unit.work.backdropUrl, convex)" alt="" class="size-full object-cover opacity-40" />
      <div class="absolute inset-0 bg-gradient-to-r from-slate-950 via-slate-950/80 to-transparent" />
    </div>

    <div class="relative z-10 flex h-full max-w-[65rem] flex-col justify-center gap-[2rem]">
      <template v-if="error || gone">
        <h1 class="text-[length:var(--tv-text-dialog)] font-bold text-white">
          {{ error ? "This episode couldn't be loaded." : "This episode isn't in the library anymore." }}
        </h1>
        <button :ref="(el) => scope.register('fallback', 'back', el)" type="button" class="tv-btn self-start" @click="navigateTo(backTo)">
          <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
          <span>Back</span>
        </button>
      </template>

      <template v-else-if="unit">
        <p class="text-[length:var(--tv-text-row)] font-semibold text-slate-400">{{ unit.work.title }} · {{ episodeCode(unit) }}</p>
        <h1 class="text-[length:var(--tv-text-heading)] font-bold text-white">{{ unit.title ?? `Episode ${unit.episode ?? ''}` }}</h1>
        <p v-if="facts.length > 0" class="text-[length:var(--tv-text-min)] text-slate-300 tabular-nums">{{ facts.join(' · ') }}</p>
        <p v-if="unit.overview" class="line-clamp-4 text-[length:var(--tv-text-body)] text-slate-200">{{ unit.overview }}</p>

        <div class="flex flex-wrap items-center gap-[1.25rem]">
          <template v-if="canPlayMain && actions">
            <button
              :ref="(el) => scope.register('actions', 'main', el)"
              type="button"
              class="tv-btn"
              @click="navigateTo(playPath(unit.unitId, actions.main.at))"
            >
              <UIcon :name="actions.main.icon" class="size-[2rem]" />
              <span>{{ actions.main.label }}</span>
            </button>
            <button
              v-if="actions.startOver"
              :ref="(el) => scope.register('actions', 'startOver', el)"
              type="button"
              class="tv-btn"
              @click="navigateTo(playPath(unit.unitId, actions.startOver.at))"
            >
              <UIcon :name="actions.startOver.icon" class="size-[2rem]" />
              <span>{{ actions.startOver.label }}</span>
            </button>
          </template>
          <div v-else-if="block?.name === 'preparingHere'">
            <PlayerPreparingHere />
          </div>
          <div v-else>
            <PlayerWaitBlock :state="unit.state" :kind="unit.work.kind" />
          </div>

          <button
            v-if="canToggleWatched"
            :ref="(el) => scope.register('actions', 'watched', el)"
            type="button"
            class="tv-btn tv-btn-icon"
            :aria-pressed="unit.watch.watched"
            :aria-label="unit.watch.watched ? 'Watched' : 'Mark as watched'"
            @click="toggleWatched"
          >
            <UIcon :name="unit.watch.watched ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="size-[2rem]" />
          </button>

          <button
            v-if="previous"
            :ref="(el) => scope.register('actions', 'previous', el)"
            type="button"
            class="tv-btn"
            @click="navigateTo(`/watch/${workId}/${previous.unitId}`)"
          >
            <UIcon name="i-lucide-chevron-left" class="size-[2rem]" />
            <span>Episode {{ previous.episode }}</span>
          </button>

          <button
            v-if="next"
            :ref="(el) => scope.register('actions', 'next', el)"
            type="button"
            class="tv-btn"
            @click="navigateTo(`/watch/${workId}/${next.unitId}`)"
          >
            <span>Episode {{ next.episode }}</span>
            <UIcon name="i-lucide-chevron-right" class="size-[2rem]" />
          </button>

          <button :ref="(el) => scope.register('actions', 'back', el)" type="button" class="tv-btn" @click="navigateTo(backTo)">
            <UIcon name="i-lucide-arrow-left" class="size-[2rem]" />
            <span>Back</span>
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
