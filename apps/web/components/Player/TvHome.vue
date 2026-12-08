<script setup lang="ts">
import type { PlayerHome, PlayerUnitCard, PlayerWorkCard } from '@omnarr/contracts';

import { type FocusZone, zoneTarget } from '~/lib/focus';
import { playPath, progressOf, timeLeft } from '~/lib/player';
import { isHomeEmpty, recentLine, shownLibraries, stillCardText } from '~/lib/viewerHome';
import { titlePath } from '~/lib/viewerRoutes';
import { isPlayable } from '~/lib/viewerStates';

const props = defineProps<{
  home: PlayerHome | undefined;
  error: Error | undefined;
}>();

const emit = defineEmits<{ retry: [] }>();

const menu = useTvMenu();
const routeMemory = useTvFocusMemory();
const container = ref<HTMLElement | null>(null);
const rowElements = new Map<string, HTMLElement>();

type TvHomeRow =
  | { id: string; title: string; shape: 'still'; partway: boolean; items: { id: string; workId: string; card: PlayerUnitCard }[] }
  | { id: string; title: string; shape: 'poster'; items: { id: string; workId: string; work: PlayerWorkCard; line?: string }[] };

const rows = computed<TvHomeRow[]>(() => {
  const data = props.home;
  if (!data) return [];
  const list: TvHomeRow[] = [];
  if (data.continueWatching.length > 0) {
    list.push({
      id: 'continue',
      title: 'Continue watching',
      shape: 'still',
      partway: true,
      items: data.continueWatching.map((card) => ({ id: card.unitId, workId: card.work.workId, card })),
    });
  }
  if (data.nextUp.length > 0) {
    list.push({
      id: 'nextUp',
      title: 'Next up',
      shape: 'still',
      partway: false,
      items: data.nextUp.map((card) => ({ id: card.unitId, workId: card.work.workId, card })),
    });
  }
  if (data.recentlyAdded.length > 0) {
    list.push({
      id: 'recent',
      title: 'Recently added',
      shape: 'poster',
      items: data.recentlyAdded.map((item) => ({ id: item.work.workId, workId: item.work.workId, work: item.work, line: recentLine(item) })),
    });
  }
  for (const library of shownLibraries(data)) {
    list.push({
      id: `lib-${library.libraryId}`,
      title: library.name,
      shape: 'poster',
      items: library.works.map((work) => ({ id: work.workId, workId: work.workId, work })),
    });
  }
  return list;
});

const empty = computed(() => Boolean(props.home && isHomeEmpty(props.home)));

const zones = computed<FocusZone[]>(() => {
  if (props.error) return [{ id: 'error', orientation: 'horizontal', items: [{ id: 'retry' }] }];
  if (!props.home || empty.value) return [];
  return rows.value.map((row) => ({
    id: row.id,
    orientation: 'horizontal' as const,
    items: row.items.map((item) => ({ id: item.id })),
  }));
});

watch(
  empty,
  (isEmpty) => {
    if (isEmpty && !menu.open.value) menu.openMenu();
  },
  { immediate: true },
);

function setRowElement(rowId: string, el: Element | ComponentPublicInstance | null) {
  if (el instanceof HTMLElement) rowElements.set(rowId, el);
  else rowElements.delete(rowId);
}

const firstTarget = computed(() => {
  const firstZone = zones.value[0];
  return firstZone ? zoneTarget(firstZone, {}) : undefined;
});

function openWork(zoneId: string, itemId: string, workId: string) {
  routeMemory.value = { ...routeMemory.value, '/watch': { zoneId, itemId } };
  void navigateTo(titlePath(workId));
}

const scope = useFocusScope({
  active: computed(() => !menu.open.value && zones.value.length > 0),
  zones,
  container,
  initial: () => {
    if (props.error) return { zoneId: 'error', itemId: 'retry' };
    return routeMemory.value['/watch'] ?? firstTarget.value;
  },
  onEdge(zoneId, _itemId, direction) {
    if (props.error) {
      if (direction === 'left') {
        menu.openMenu(() => scope.ensureFocus());
        return 'handled';
      }
      return undefined;
    }
    const rowIndex = zones.value.findIndex((zone) => zone.id === zoneId);
    if (rowIndex === -1) return undefined;
    if (direction === 'left') {
      menu.openMenu(() => scope.ensureFocus());
      return 'handled';
    }
    if (direction === 'up' && rowIndex > 0) return zoneTarget(zones.value[rowIndex - 1]!, scope.memory.value);
    if (direction === 'down' && rowIndex < zones.value.length - 1) return zoneTarget(zones.value[rowIndex + 1]!, scope.memory.value);
    return undefined;
  },
  onSelect(zoneId, itemId) {
    if (zoneId === 'error' && itemId === 'retry') {
      emit('retry');
      return true;
    }
    const row = rows.value.find((candidate) => candidate.id === zoneId);
    const item = row?.items.find((candidate) => candidate.id === itemId);
    if (!item) return false;
    openWork(zoneId, itemId, item.workId);
    return true;
  },
  onMediaKey(key, zoneId, itemId) {
    if (key !== 'playPause' && key !== 'play') return false;
    if (!zoneId || !itemId) return false;
    const row = rows.value.find((candidate) => candidate.id === zoneId);
    if (!row || row.shape !== 'still') return false;
    const item = row.items.find((candidate) => candidate.id === itemId);
    if (!item || !isPlayable(item.card.state)) return false;
    routeMemory.value = { ...routeMemory.value, '/watch': { zoneId, itemId } };
    void navigateTo(playPath(item.card.unitId, item.card.watch.resumeSeconds ?? 0));
    return true;
  },
  onBack(zoneId, itemId) {
    const first = firstTarget.value;
    if (!first) return false;
    if (zoneId === first.zoneId && itemId === first.itemId) return false;
    scope.focusTarget(first);
    return true;
  },
  onFocusChange(zoneId, _itemId, el) {
    const rowEl = rowElements.get(zoneId);
    if (rowEl) scrollTvElementIntoView(rowEl, 'start', 'nearest');
    scrollTvElementIntoView(el, 'nearest', 'nearest');
  },
});

const SKELETON_ROWS = 3;
</script>

<template>
  <div ref="container" class="tv-no-scrollbar h-full overflow-y-auto py-[var(--tv-safe-y)] pl-[1.5rem] pr-[var(--tv-safe-x)]" data-tv-screen="home">
    <h1 class="sr-only">Home</h1>

    <PlayerTvLibraryState v-if="error" kind="error" :register-retry="(el) => scope.register('error', 'retry', el)" @retry="emit('retry')" />

    <div v-else-if="!home" class="space-y-[3.5rem]" aria-busy="true">
      <div v-for="row in SKELETON_ROWS" :key="row" class="space-y-[1.5rem]">
        <div class="h-[2rem] w-[16rem] animate-pulse rounded-lg bg-slate-800" />
        <div class="flex gap-[2rem] overflow-hidden">
          <div v-for="i in 4" :key="i" class="h-[15.75rem] w-[28rem] shrink-0 animate-pulse rounded-2xl bg-slate-800" />
        </div>
      </div>
    </div>

    <PlayerTvLibraryState v-else-if="empty" kind="empty" />

    <div v-else class="space-y-[3.5rem] pb-[12rem]">
      <section v-for="row in rows" :key="row.id" :ref="(el) => setRowElement(row.id, el)" class="scroll-mt-[var(--tv-safe-y)] space-y-[1.25rem]">
        <h2 class="text-[length:var(--tv-text-row)] font-semibold text-white">{{ row.title }}</h2>

        <div v-if="row.shape === 'still'" class="tv-no-scrollbar -mx-[1.5rem] -my-[1.5rem] flex gap-[2rem] overflow-x-auto px-[1.5rem] py-[1.5rem]">
          <button
            v-for="item in row.items"
            :key="item.id"
            :ref="(el) => scope.register(row.id, item.id, el)"
            type="button"
            class="tv-card flex w-[28rem] shrink-0 flex-col gap-[0.75rem] text-left"
            @click="openWork(row.id, item.id, item.workId)"
          >
            <div class="tv-card-media relative h-[15.75rem] w-[28rem] overflow-hidden rounded-2xl bg-slate-900">
              <Poster
                :src="item.card.stillUrl ?? item.card.work.backdropUrl"
                alt=""
                kind="still"
                size="fill"
                :class="isPlayable(item.card.state) && item.card.stillUrl ? '' : 'opacity-60 grayscale'"
              />
              <span v-if="!isPlayable(item.card.state)" class="absolute bottom-[0.75rem] left-[0.75rem]">
                <PlayerStateBadge :state="item.card.state" :kind="item.card.work.kind" on-image />
              </span>
              <span
                v-if="progressOf(item.card.watch, item.card.durationSeconds) !== null"
                class="absolute inset-x-0 bottom-0 h-[0.375rem] bg-black/50"
                aria-hidden="true"
              >
                <span class="block h-full bg-white" :style="{ width: `${(progressOf(item.card.watch, item.card.durationSeconds) ?? 0) * 100}%` }" />
              </span>
            </div>
            <div class="min-w-0 space-y-[0.25rem]">
              <p class="tv-card-title truncate text-[length:var(--tv-text-body)] font-semibold text-slate-300">
                {{ stillCardText(item.card).title }}
              </p>
              <p v-if="stillCardText(item.card).line" class="truncate text-[length:var(--tv-text-min)] text-slate-400">
                {{ stillCardText(item.card).line }}
              </p>
              <p
                v-if="row.partway && timeLeft(item.card.watch, item.card.durationSeconds)"
                class="truncate text-[length:var(--tv-text-min)] text-slate-400 tabular-nums"
              >
                {{ timeLeft(item.card.watch, item.card.durationSeconds) }}
              </p>
            </div>
          </button>
        </div>

        <div v-else class="tv-no-scrollbar -mx-[1.5rem] -my-[1.5rem] flex gap-[2rem] overflow-x-auto px-[1.5rem] py-[1.5rem]">
          <PlayerTvPosterCard
            v-for="item in row.items"
            :key="item.id"
            :work="item.work"
            :line="item.line"
            fixed-size
            :register-el="(el) => scope.register(row.id, item.id, el)"
            @select="openWork(row.id, item.id, item.workId)"
          />
        </div>
      </section>
    </div>
  </div>
</template>
