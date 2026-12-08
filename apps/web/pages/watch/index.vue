<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { isHomeEmpty, recentLine, shownLibraries } from '~/lib/viewerHome';
import { HOME_BACK, seeAllPath } from '~/lib/viewerRoutes';

definePageMeta({ layout: 'player' });

const { data: home, error } = useViewerQuery(api.api.player.home, {});
const isTv = useTv();
const back = useViewerBack();
onMounted(() => (back.value = HOME_BACK));

const libraries = computed(() => (home.value ? shownLibraries(home.value) : []));
const SKELETON_ROWS = 3;

function retry() {
  window.location.reload();
}
</script>

<template>
  <PlayerTvHome v-if="isTv" :home="home" :error="error" @retry="retry" />
  <div v-else>
    <h1 class="sr-only">Home</h1>
    <UEmpty
      v-if="error"
      icon="i-lucide-wifi-off"
      title="The library couldn't be loaded."
      description="Check your connection. It loads again on its own once omnarr can be reached."
      :actions="[{ label: 'Try again', icon: 'i-lucide-refresh-cw', onClick: retry }]"
    />
    <div v-else-if="!home" class="space-y-8" aria-busy="true">
      <div v-for="row in SKELETON_ROWS" :key="row" class="space-y-3">
        <USkeleton class="h-6 w-40" />
        <div class="flex gap-3 overflow-hidden sm:gap-4">
          <USkeleton v-for="i in 4" :key="i" class="aspect-video w-[77%] shrink-0 rounded-lg sm:w-1/3 lg:w-1/4" />
        </div>
      </div>
    </div>
    <UEmpty
      v-else-if="isHomeEmpty(home)"
      icon="i-lucide-clapperboard"
      title="Nothing to watch yet."
      description="Series and movies show up here as soon as they are ready to play."
    />
    <div v-else class="space-y-8">
      <PlayerRow v-if="home.continueWatching.length" v-slot="{ item }" title="Continue watching" :items="home.continueWatching" shape="still">
        <PlayerStillCard :card="item" partway />
      </PlayerRow>
      <PlayerRow v-if="home.nextUp.length" v-slot="{ item }" title="Next up" :items="home.nextUp" shape="still">
        <PlayerStillCard :card="item" />
      </PlayerRow>
      <PlayerRow v-if="home.recentlyAdded.length" v-slot="{ item }" title="Recently added" :items="home.recentlyAdded" shape="poster">
        <PlayerWorkCard :work="item.work" :line="recentLine(item)" />
      </PlayerRow>
      <PlayerRow
        v-for="library in libraries"
        :key="library.libraryId"
        v-slot="{ item }"
        :title="library.name"
        :items="library.works"
        shape="poster"
        :see-all="seeAllPath(library.kind)"
      >
        <PlayerWorkCard :work="item" />
      </PlayerRow>
    </div>
  </div>
</template>
