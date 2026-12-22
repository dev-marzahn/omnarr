<script setup lang="ts">
import type { PlayerUnitRow } from '@omnarr/contracts';

import { downloadsHere } from '~/lib/offline/here';
import { UNSUPPORTED } from '~/lib/offlineDialogs';
import { entryNames, newlyFinished, offlineGroups } from '~/lib/offlineList';
import { PLAYER_HOME } from '~/lib/shells';
import { sizeOf } from '~/lib/sizes';
import { VIEWER_LIBRARY } from '~/lib/viewerRoutes';

definePageMeta({
  layout: 'player',
  middleware: () => (downloadsHere() ? undefined : navigateTo(PLAYER_HOME, { replace: true })),
});

const SKELETON_ROWS = 3;
const SKELETON_AFTER_MS = 300;

const { support, isRead, usage } = useOffline();
const { downloads } = useOfflineActions();
const groups = computed(() => offlineGroups(downloads.value));

const announced = ref('');
watch(downloads, (now, before) => {
  const finished = newlyFinished(now, before);
  if (finished) announced.value = `On this phone: ${entryNames(finished.title).spoken}`;
});

const empty = computed(() => {
  if (support.value && support.value !== 'supported') return UNSUPPORTED[support.value];
  return isRead.value ? { title: 'Nothing on this phone yet.', text: 'Tap Download on an episode or movie to watch it without a connection.' } : undefined;
});
const isSlow = ref(false);
const slowTimer = setTimeout(() => (isSlow.value = true), SKELETON_AFTER_MS);
onScopeDispose(() => clearTimeout(slowTimer));

const heading = useTemplateRef('heading');
const list = useTemplateRef('list');
const shownIds = computed(() => groups.value.flatMap((group) => group.downloads.map(({ title }) => title.unitId)));
watch(
  shownIds,
  (now, before) => {
    const removedAt = before.findIndex((unitId) => !now.includes(unitId));
    if (removedAt < 0 || document.activeElement !== document.body) return;
    const entries = list.value?.querySelectorAll('li') ?? [];
    const next = entries[Math.min(removedAt, entries.length - 1)] ?? heading.value;
    next?.focus();
  },
  { flush: 'post' },
);

const asking = shallowRef<PlayerUnitRow>();
const askOpen = ref(false);
function askResume(unit: PlayerUnitRow) {
  asking.value = unit;
  askOpen.value = true;
}
</script>

<template>
  <div>
    <div class="flex items-baseline justify-between gap-3">
      <h1 ref="heading" tabindex="-1" class="text-xl font-bold text-highlighted outline-none">On this phone</h1>
      <p v-if="usage.ownBytes > 0" class="shrink-0 text-sm text-muted tabular-nums">{{ sizeOf(usage.ownBytes) }} used</p>
    </div>
    <p role="status" class="sr-only">{{ announced }}</p>
    <div v-if="groups.length > 0" ref="list">
      <OfflineMayBeDeleted class="mt-2" />
      <section v-for="group in groups" :key="group.title" class="mt-5">
        <h2 class="text-sm font-semibold text-muted">{{ group.title }}</h2>
        <ul class="divide-y divide-default">
          <OfflineEntry v-for="download in group.downloads" :key="download.title.unitId" :download="download" @ask-resume="askResume" />
        </ul>
      </section>
    </div>
    <UEmpty
      v-else-if="empty"
      icon="i-lucide-smartphone"
      :title="empty.title"
      :description="empty.text"
      :actions="[{ label: 'Go to Library', icon: 'i-lucide-library', to: VIEWER_LIBRARY, color: 'neutral' }]"
      class="mt-5"
    />
    <div v-else-if="isSlow" class="mt-5 divide-y divide-default" aria-busy="true">
      <div v-for="row in SKELETON_ROWS" :key="row" class="flex gap-3 py-3">
        <USkeleton class="aspect-video w-32 shrink-0 rounded-lg" />
        <div class="flex-1 space-y-2">
          <USkeleton class="h-5 w-2/3" />
          <USkeleton class="h-4 w-1/2" />
          <USkeleton class="h-4 w-1/3" />
        </div>
      </div>
    </div>
    <PlayerResumeModal v-model:open="askOpen" :unit="asking" />
  </div>
</template>
