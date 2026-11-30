<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { episodeCode, startAt } from '~/lib/player';
import { routeId } from '~/lib/routeId';

definePageMeta({ layout: false });

const route = useRoute();
const router = useRouter();
const unitId = routeId<'units'>(route.params.unitId);
const { data: unit } = useViewerQuery(api.api.player.unit, unitId ? { unitId } : 'skip');

const title = computed(() => unit.value?.title ?? unit.value?.work.title ?? '');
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
</script>

<template>
  <PlayerScreen v-if="unitId" :unit-id="unitId" :start-at="startAt(route.query)" :title="title" :context="context" @leave="leave" />
</template>
