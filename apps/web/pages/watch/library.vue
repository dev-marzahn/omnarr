<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { LIBRARY_TYPES, type LibraryType, libraryTypeOf, shownWorks, viewerLibraryQuery, viewerLibraryState } from '~/lib/player';
import { libraryBack } from '~/lib/viewerRoutes';

definePageMeta({ layout: 'player' });

const route = useRoute();
const router = useRouter();
const isTv = useTv();
const series = useViewerQuery(api.api.player.library, { kind: 'series' });
const movies = useViewerQuery(api.api.player.library, { kind: 'movies' });

const fromRoute = computed(() => viewerLibraryState(route.query));
const text = ref(fromRoute.value.q);
const type = ref<LibraryType>(fromRoute.value.type);
watch(fromRoute, (routed) => {
  if (routed.q !== text.value.trim()) text.value = routed.q;
  type.value = routed.type;
});
const selectType = (value: string | undefined) => (type.value = libraryTypeOf(value));
const state = computed(() => ({ q: text.value, type: type.value }));
watch(state, () => void router.replace({ query: viewerLibraryQuery(state.value) }));
const back = useViewerBack();
watch(state, () => (back.value = libraryBack(viewerLibraryQuery(state.value))), { immediate: true });

const error = computed(() => series.error.value ?? movies.error.value);
const loaded = computed(() => (series.data.value && movies.data.value ? { series: series.data.value.works, movies: movies.data.value.works } : undefined));
const empty = computed(() => loaded.value && loaded.value.series.length + loaded.value.movies.length === 0);
const shown = computed(() => (loaded.value ? shownWorks(loaded.value.series, loaded.value.movies, { q: text.value, type: type.value }) : []));
const TYPE_LABEL: Record<LibraryType, string> = { all: 'All', series: 'Series', movies: 'Movies' };
const filters = LIBRARY_TYPES.map((value) => ({ value, label: TYPE_LABEL[value] }));
const noMatch = computed(() =>
  type.value === 'all'
    ? `Nothing matches “${text.value.trim()}”. Check the spelling, or try part of the title.`
    : `Only ${type.value} are shown. Try All, or part of the title.`,
);
const GRID = 'grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-5 md:grid-cols-5 lg:grid-cols-6';

function retry() {
  window.location.reload();
}
</script>

<template>
  <PlayerTvLibrary
    v-if="isTv"
    v-model:text="text"
    v-model:type="type"
    :shown="shown"
    :loaded="Boolean(loaded)"
    :empty="Boolean(empty)"
    :error="error"
    :no-match="noMatch"
    @retry="retry"
  />
  <div v-else>
    <h1 class="sr-only">Library</h1>
    <UEmpty
      v-if="error"
      icon="i-lucide-wifi-off"
      title="The library couldn't be loaded."
      description="Check your connection. It loads again on its own once omnarr can be reached."
      :actions="[{ label: 'Try again', icon: 'i-lucide-refresh-cw', onClick: retry }]"
    />
    <UEmpty
      v-else-if="empty"
      icon="i-lucide-clapperboard"
      title="Nothing to watch yet."
      description="Series and movies show up here as soon as they are ready to play."
    />
    <template v-else>
      <div class="mb-5 flex items-center gap-3">
        <UInput
          v-model="text"
          icon="i-lucide-search"
          size="lg"
          placeholder="Search titles"
          aria-label="Search titles"
          class="min-w-0 flex-1 sm:w-96 sm:flex-none"
        >
          <template v-if="text" #trailing>
            <UButton color="neutral" variant="link" size="sm" icon="i-lucide-x" aria-label="Clear search" @click="text = ''" />
          </template>
        </UInput>
        <span class="hidden flex-1 sm:block" />
        <ResponsiveFilter :model-value="type" :items="filters" class="w-32 shrink-0 sm:w-auto" @update:model-value="selectType" />
      </div>
      <div v-if="!loaded" :class="GRID">
        <div v-for="i in 12" :key="i" class="space-y-2">
          <USkeleton class="aspect-[2/3] w-full rounded-lg" />
          <USkeleton class="h-4 w-3/4" />
          <USkeleton class="h-3 w-1/2" />
        </div>
      </div>
      <UEmpty v-else-if="shown.length === 0" icon="i-lucide-search-x" :title="noMatch" :actions="[{ label: 'Clear search', onClick: () => (text = '') }]" />
      <div v-else :class="GRID">
        <PlayerWorkCard v-for="work in shown" :key="work.workId" :work="work" />
      </div>
    </template>
  </div>
</template>
