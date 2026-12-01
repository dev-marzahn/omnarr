<script setup lang="ts">
import { api } from '@omnarr/backend/api';
import type { PlayerUnitRow } from '@omnarr/contracts';

import { episodeCode, playPath, startAt } from '~/lib/player';
import { routeId } from '~/lib/routeId';

definePageMeta({ layout: false, key: 'player' });

const route = useRoute();
const router = useRouter();
const unitId = computed(() => routeId<'units'>(route.params.unitId));
const from = computed(() => startAt(route.query));
const { data: unit } = useViewerQuery(api.api.player.unit, () => (unitId.value ? { unitId: unitId.value } : 'skip'));

const title = computed(() => unit.value?.title ?? unit.value?.work.title ?? '');
const workTitle = computed(() => unit.value?.work.title ?? '');
const context = computed(() => {
  const u = unit.value;
  if (!u) return '';
  if (u.work.kind === 'movie') return u.work.year === undefined ? '' : String(u.work.year);
  return `${u.work.title} · ${episodeCode(u)}`;
});
const leaveTo = computed(() => {
  const u = unit.value;
  if (!u) return '/watch';
  return u.work.kind === 'movie' ? `/watch/${u.work.workId}` : `/watch/${u.work.workId}/${u.unitId}`;
});

function leave() {
  if (window.history.state?.back) router.back();
  else void navigateTo(leaveTo.value);
}

const playNext = (next: PlayerUnitRow) => router.replace(playPath(next.unitId, next.watch.resumeSeconds ?? 0));
</script>

<template>
  <PlayerScreen
    v-if="unitId"
    :unit-id="unitId"
    :start-at="from"
    :title="title"
    :context="context"
    :work-title="workTitle"
    @leave="leave"
    @play-next="playNext"
  />
</template>
