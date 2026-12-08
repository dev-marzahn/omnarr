<script setup lang="ts">
import type { PlayerWorkCard } from '@omnarr/contracts';

import { type FocusZone, preferredFromItems } from '~/lib/focus';
import { LIBRARY_TYPES, type LibraryType } from '~/lib/player';
import { PLAYER_HOME } from '~/lib/shells';
import { titlePath } from '~/lib/viewerRoutes';

const props = defineProps<{
  shown: PlayerWorkCard[];
  loaded: boolean;
  empty: boolean;
  error: Error | undefined;
  noMatch: string;
}>();

const text = defineModel<string>('text', { required: true });
const type = defineModel<LibraryType>('type', { required: true });
const emit = defineEmits<{ retry: [] }>();

const menu = useTvMenu();
const routeMemory = useTvFocusMemory();
const container = ref<HTMLElement | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);
const editingSearch = ref(false);

const TYPE_LABEL: Record<LibraryType, string> = { all: 'All', series: 'Series', movies: 'Movies' };
const COLUMNS = 6;

const zones = computed<FocusZone[]>(() => {
  if (props.error) return [{ id: 'error', orientation: 'horizontal', items: [{ id: 'retry' }] }];
  if (!props.loaded || props.empty) return [];
  const list: FocusZone[] = [
    { id: 'search', orientation: 'horizontal', items: [{ id: 'search' }] },
    { id: 'filters', orientation: 'horizontal', items: LIBRARY_TYPES.map((value) => ({ id: value })) },
  ];
  if (props.shown.length > 0) {
    list.push({
      id: 'grid',
      orientation: 'grid',
      columns: COLUMNS,
      items: props.shown.map((work) => ({ id: work.workId })),
    });
  } else if (text.value) {
    list.push({
      id: 'empty-action',
      orientation: 'horizontal',
      items: [{ id: 'clear' }],
    });
  }
  return list;
});

watch(
  () => props.empty,
  (isEmpty) => {
    if (isEmpty && !menu.open.value) menu.openMenu();
  },
  { immediate: true },
);

function openWork(workId: string) {
  routeMemory.value = { ...routeMemory.value, '/watch/library': { zoneId: 'grid', itemId: workId } };
  void navigateTo(titlePath(workId));
}

const scope = useFocusScope({
  active: computed(() => !menu.open.value && !editingSearch.value && zones.value.length > 0),
  zones,
  container,
  initial: () => {
    if (props.error) return { zoneId: 'error', itemId: 'retry' };
    const saved = routeMemory.value['/watch/library'];
    if (saved) return saved;
    const first = props.shown[0];
    if (first) return { zoneId: 'grid', itemId: first.workId };
    return { zoneId: 'filters', itemId: type.value };
  },
  onEdge(zoneId, itemId, direction) {
    if (zoneId === 'error') {
      if (direction === 'left') {
        menu.openMenu(() => scope.ensureFocus());
        return 'handled';
      }
      return undefined;
    }
    if (zoneId === 'search') {
      if (direction === 'left') {
        menu.openMenu(() => scope.ensureFocus());
        return 'handled';
      }
      if (direction === 'down') return { zoneId: 'filters', itemId: type.value };
      return undefined;
    }
    if (zoneId === 'filters') {
      if (direction === 'left' && itemId === LIBRARY_TYPES[0]) {
        menu.openMenu(() => scope.ensureFocus());
        return 'handled';
      }
      if (direction === 'up') return { zoneId: 'search', itemId: 'search' };
      if (direction === 'down') {
        if (props.shown.length > 0) {
          const pick = preferredFromItems(
            props.shown.slice(0, COLUMNS).map((work) => ({ id: work.workId })),
            scope.memory.value.grid,
          );
          if (pick) return { zoneId: 'grid', itemId: pick };
        }
        if (text.value) return { zoneId: 'empty-action', itemId: 'clear' };
      }
      return undefined;
    }
    if (zoneId === 'grid') {
      if (direction === 'left') {
        menu.openMenu(() => scope.ensureFocus());
        return 'handled';
      }
      if (direction === 'up') return { zoneId: 'filters', itemId: type.value };
      return undefined;
    }
    if (zoneId === 'empty-action') {
      if (direction === 'up') return { zoneId: 'filters', itemId: type.value };
      if (direction === 'left') {
        menu.openMenu(() => scope.ensureFocus());
        return 'handled';
      }
    }
    return undefined;
  },
  onSelect(zoneId, itemId) {
    if (zoneId === 'error' && itemId === 'retry') {
      emit('retry');
      return true;
    }
    if (zoneId === 'search') {
      editingSearch.value = true;
      void nextTick(() => searchInput.value?.focus());
      return true;
    }
    if (zoneId === 'filters') {
      type.value = itemId as LibraryType;
      return true;
    }
    if (zoneId === 'empty-action' && itemId === 'clear') {
      text.value = '';
      return true;
    }
    if (zoneId === 'grid') {
      openWork(itemId);
      return true;
    }
    return false;
  },
  onBack(zoneId) {
    if (zoneId === 'grid' || zoneId === 'empty-action') {
      scope.focusTarget({ zoneId: 'filters', itemId: type.value });
      return true;
    }
    void navigateTo(PLAYER_HOME);
    return true;
  },
  onFocusChange(_zoneId, _itemId, el) {
    scrollTvElementIntoView(el, 'nearest', 'nearest');
  },
});

function finishSearch() {
  editingSearch.value = false;
  searchInput.value?.blur();
  void nextTick(() => scope.focusTarget({ zoneId: 'search', itemId: 'search' }));
}

function onSearchKeyDown(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    finishSearch();
  }
}
</script>

<template>
  <div ref="container" class="tv-no-scrollbar h-full overflow-y-auto py-[var(--tv-safe-y)] pr-[var(--tv-safe-x)]" data-tv-screen="library">
    <h1 class="sr-only">Library</h1>

    <PlayerTvLibraryState v-if="error" kind="error" :register-retry="(el) => scope.register('error', 'retry', el)" @retry="emit('retry')" />
    <PlayerTvLibraryState v-else-if="empty" kind="empty" />

    <div v-else class="space-y-[2rem] pb-[6rem]">
      <div class="flex flex-col gap-[1.5rem]">
        <div
          :ref="(el) => scope.register('search', 'search', el)"
          tabindex="0"
          role="searchbox"
          aria-label="Search titles"
          class="tv-field flex w-[42rem] items-center gap-[1rem] px-[1.5rem]"
          @click="
            editingSearch = true;
            searchInput?.focus();
          "
        >
          <UIcon name="i-lucide-search" class="size-[2rem] shrink-0 text-slate-400" />
          <input
            ref="searchInput"
            v-model="text"
            type="text"
            tabindex="-1"
            placeholder="Search titles"
            aria-label="Search titles input"
            class="w-full bg-transparent text-[length:var(--tv-text-body)] text-white placeholder-slate-400 outline-none"
            @keydown="onSearchKeyDown"
            @blur="editingSearch = false"
          />
        </div>

        <div class="flex items-center gap-[1.25rem]" role="group" aria-label="Filter library">
          <button
            v-for="value in LIBRARY_TYPES"
            :key="value"
            :ref="(el) => scope.register('filters', value, el)"
            type="button"
            class="tv-btn"
            :data-active="type === value"
            :aria-pressed="type === value"
            @click="type = value"
          >
            {{ TYPE_LABEL[value] }}
          </button>
        </div>
      </div>

      <div v-if="!loaded" class="grid grid-cols-6 gap-x-[2rem] gap-y-[2.5rem]" aria-busy="true">
        <div v-for="i in 12" :key="i" class="space-y-[0.75rem]">
          <div class="aspect-[2/3] w-full animate-pulse rounded-2xl bg-slate-800" />
          <div class="h-[1.75rem] w-3/4 animate-pulse rounded bg-slate-800" />
          <div class="h-[1.5rem] w-1/2 animate-pulse rounded bg-slate-800" />
        </div>
      </div>

      <div v-else-if="shown.length === 0" class="flex flex-col items-start gap-[1.5rem] pt-[3rem]">
        <UIcon name="i-lucide-search-x" class="size-[3.5rem] text-slate-400" />
        <p class="text-[length:var(--tv-text-row)] font-semibold text-white">{{ noMatch }}</p>
        <button v-if="text" :ref="(el) => scope.register('empty-action', 'clear', el)" type="button" class="tv-btn" @click="text = ''">Clear search</button>
      </div>

      <div v-else class="-m-[0.75rem] grid grid-cols-6 gap-x-[2rem] gap-y-[2.5rem] p-[0.75rem]">
        <PlayerTvPosterCard
          v-for="work in shown"
          :key="work.workId"
          :work="work"
          :register-el="(el) => scope.register('grid', work.workId, el)"
          @select="openWork(work.workId)"
        />
      </div>
    </div>
  </div>
</template>
