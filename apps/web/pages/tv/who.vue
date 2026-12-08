<script setup lang="ts">
import type { DeviceViewerDto } from '@omnarr/contracts';

import { TV_CODE_PATH } from '~/lib/tvLaunch';
import {
  ADD_VIEWER_ITEM_ID,
  diffRemovedViewers,
  MANAGE_ITEM_ID,
  manageZones,
  pickerArrivalItemId,
  pickerZones,
  removeViewerFlow,
  selectViewerFlow,
  signedOutToastText,
  viewerInitial,
} from '~/lib/tvWho';

definePageMeta({ layout: false });

const route = useRoute();
const router = useRouter();
const store = useDeviceStore();
const { data: viewersData, isLoading } = useDeviceViewers();
const { switchViewer, removeViewer } = useDeviceActions();
const toast = useTvToast();

const viewers = computed<DeviceViewerDto[]>(() => viewersData.value ?? []);
const manageMode = ref(false);
const removingViewer = ref<DeviceViewerDto | null>(null);
const busy = ref(false);
const container = ref<HTMLElement | null>(null);
const locallyRemovedIds = new Set<string>();
let previousViewers: DeviceViewerDto[] = [];

const returnTo = computed(() => {
  const value = route.query.returnTo;
  return typeof value === 'string' && value.startsWith('/watch') ? value : null;
});

const zones = computed(() => (manageMode.value ? manageZones(viewers.value) : pickerZones(viewers.value)));

function openAddViewer() {
  void router.push(`${TV_CODE_PATH}?from=who`);
}

async function handleSelectViewer(viewer: DeviceViewerDto) {
  if (busy.value) return;
  busy.value = true;
  try {
    const outcome = await selectViewerFlow(viewer, { switchViewer });
    if (outcome.kind === 'navigate') {
      if (outcome.replace) void router.replace(outcome.to);
      else void router.push(outcome.to);
    } else {
      toast.show(outcome.message);
    }
  } finally {
    busy.value = false;
  }
}

function enterManage() {
  if (viewers.value.length === 0) return;
  manageMode.value = true;
  void nextTick(() => scope.focusTarget({ zoneId: 'tiles', itemId: viewers.value[0]!.id }));
}

function exitManage() {
  manageMode.value = false;
  removingViewer.value = null;
  void nextTick(() => scope.focusTarget({ zoneId: 'tiles', itemId: MANAGE_ITEM_ID }));
}

async function confirmRemove() {
  const target = removingViewer.value;
  if (!target || busy.value) return;
  busy.value = true;
  locallyRemovedIds.add(target.id);
  try {
    const outcome = await removeViewerFlow(target, viewers.value, { removeViewer });
    removingViewer.value = null;
    if (outcome.kind === 'toCode') {
      void router.replace(TV_CODE_PATH);
      return;
    }
    if (outcome.toast) toast.show(outcome.toast);
    void nextTick(() => scope.focusTarget({ zoneId: 'tiles', itemId: outcome.focusViewerId }));
  } finally {
    busy.value = false;
  }
}

function cancelRemove() {
  const target = removingViewer.value;
  removingViewer.value = null;
  if (target) {
    void nextTick(() => scope.focusTarget({ zoneId: 'tiles', itemId: target.id }));
  }
}

const scope = useFocusScope({
  active: computed(() => removingViewer.value === null && viewers.value.length > 0),
  zones,
  container,
  initial: () => {
    const focusParam = typeof route.query.focus === 'string' ? route.query.focus : undefined;
    return {
      zoneId: 'tiles',
      itemId: pickerArrivalItemId(viewers.value, { focusParam, lastViewerId: store.getLastViewerId() }),
    };
  },
  onEdge(zoneId, _itemId, direction) {
    if (!manageMode.value) return undefined;
    if (zoneId === 'tiles' && direction === 'up') return { zoneId: 'done', itemId: 'done' };
    if (zoneId === 'done' && direction === 'down') {
      const remembered = scope.memory.value.tiles;
      const fallback = viewers.value[0]?.id;
      const itemId = remembered && viewers.value.some((v) => v.id === remembered) ? remembered : fallback;
      return itemId ? { zoneId: 'tiles', itemId } : undefined;
    }
    return undefined;
  },
  onSelect(zoneId, itemId) {
    if (manageMode.value) {
      if (zoneId === 'done') {
        exitManage();
        return true;
      }
      const viewer = viewers.value.find((item) => item.id === itemId);
      if (viewer) removingViewer.value = viewer;
      return true;
    }
    if (itemId === ADD_VIEWER_ITEM_ID) {
      openAddViewer();
      return true;
    }
    if (itemId === MANAGE_ITEM_ID) {
      enterManage();
      return true;
    }
    const viewer = viewers.value.find((item) => item.id === itemId);
    if (viewer) void handleSelectViewer(viewer);
    return true;
  },
  onBack() {
    if (manageMode.value) {
      exitManage();
      return true;
    }
    if (returnTo.value) {
      void router.replace(returnTo.value);
      return true;
    }
    return false;
  },
});

function notifyRemotelyRemoved(next: readonly DeviceViewerDto[]) {
  const gone = diffRemovedViewers(previousViewers, next, locallyRemovedIds);
  for (const viewer of gone) {
    toast.show(signedOutToastText(viewer.username, 'remote'));
  }
  const nextIds = new Set(next.map((viewer) => viewer.id));
  for (const id of locallyRemovedIds) {
    if (!nextIds.has(id)) locallyRemovedIds.delete(id);
  }
  if (gone.length > 0 && next.length > 0) {
    void nextTick(() => scope.focusTarget({ zoneId: 'tiles', itemId: next[0]!.id }));
  }
}

watch(
  viewers,
  (next) => {
    if (isLoading.value) return;
    if (next.length === 0) {
      void router.replace(TV_CODE_PATH);
      return;
    }
    if (previousViewers.length > 0) notifyRemotelyRemoved(next);
    previousViewers = next;
  },
  { immediate: true },
);

onMounted(() => {
  if (typeof route.query.signedOut === 'string' && route.query.signedOut) {
    const reason = route.query.reason === 'remote' ? 'remote' : 'wrongPin';
    toast.show(signedOutToastText(route.query.signedOut, reason));
  }
});

function isFocusedTile(itemId: string): boolean {
  return scope.focusedZoneId.value === 'tiles' && scope.focusedItemId.value === itemId;
}
</script>

<template>
  <TvScreen>
    <div ref="container" class="relative flex flex-col h-[calc(100vh-6.75rem)]">
      <div class="h-[4.5rem] flex items-center">
        <button v-if="manageMode" :ref="(el) => scope.register('done', 'done', el)" type="button" data-tv-manage-done class="tv-btn" @click="exitManage">
          Done
        </button>
      </div>

      <div class="mt-[10.5rem] flex flex-col items-center">
        <h1 class="text-[4rem] font-bold leading-tight text-white text-center">
          {{ manageMode ? 'Manage' : "Who's watching?" }}
        </h1>

        <div class="mt-[4.5rem] flex flex-wrap items-start justify-center gap-[3.5rem]">
          <button
            v-for="viewer in viewers"
            :key="viewer.id"
            :ref="(el) => scope.register('tiles', viewer.id, el)"
            type="button"
            :data-tv-viewer="viewer.id"
            :data-tv-focused="isFocusedTile(viewer.id) ? 'true' : undefined"
            class="tv-tile flex flex-col items-center w-[15rem]"
            @click="manageMode ? (removingViewer = viewer) : handleSelectViewer(viewer)"
          >
            <span class="tv-tile-ring relative size-[12.5rem] rounded-full bg-slate-700 flex items-center justify-center text-[4.5rem] font-bold text-white">
              {{ viewerInitial(viewer.username) }}
              <span
                v-if="manageMode"
                class="absolute bottom-[0.5rem] right-[0.5rem] size-[3.25rem] rounded-full bg-slate-900 border-2 border-slate-700 flex items-center justify-center text-red-300"
              >
                <UIcon name="i-lucide-trash-2" class="size-[1.75rem]" />
              </span>
              <span
                v-else-if="viewer.hasPin"
                aria-label="PIN protected"
                class="absolute bottom-[0.5rem] right-[0.5rem] size-[3.25rem] rounded-full bg-slate-900 border-2 border-slate-700 flex items-center justify-center text-slate-200"
              >
                <UIcon name="i-lucide-lock" class="size-[1.75rem]" />
              </span>
            </span>

            <span class="mt-[1.75rem] text-[2rem] font-semibold truncate max-w-full" :class="isFocusedTile(viewer.id) ? 'text-white' : 'text-slate-300'">
              {{ viewer.username }}
            </span>

            <span v-if="manageMode && isFocusedTile(viewer.id)" class="mt-[0.5rem] text-[1.5rem] text-red-300 whitespace-nowrap"> Remove from this TV </span>
          </button>

          <button
            v-if="!manageMode"
            :ref="(el) => scope.register('tiles', ADD_VIEWER_ITEM_ID, el)"
            type="button"
            data-tv-picker="add"
            :data-tv-focused="isFocusedTile(ADD_VIEWER_ITEM_ID) ? 'true' : undefined"
            class="tv-tile flex flex-col items-center w-[15rem]"
            @click="openAddViewer"
          >
            <span class="tv-tile-ring size-[12.5rem] rounded-full bg-slate-800 flex items-center justify-center text-white">
              <UIcon name="i-lucide-plus" class="size-[4rem]" />
            </span>
            <span class="mt-[1.75rem] text-[2rem] font-semibold" :class="isFocusedTile(ADD_VIEWER_ITEM_ID) ? 'text-white' : 'text-slate-300'">
              Add Viewer
            </span>
          </button>

          <button
            v-if="!manageMode"
            :ref="(el) => scope.register('tiles', MANAGE_ITEM_ID, el)"
            type="button"
            data-tv-picker="manage"
            :data-tv-focused="isFocusedTile(MANAGE_ITEM_ID) ? 'true' : undefined"
            class="tv-tile flex flex-col items-center w-[15rem]"
            @click="enterManage"
          >
            <span class="tv-tile-ring size-[12.5rem] rounded-full bg-slate-800 flex items-center justify-center text-white">
              <UIcon name="i-lucide-sliders-horizontal" class="size-[3.5rem]" />
            </span>
            <span class="mt-[1.75rem] text-[2rem] font-semibold" :class="isFocusedTile(MANAGE_ITEM_ID) ? 'text-white' : 'text-slate-300'"> Manage </span>
          </button>
        </div>
      </div>
    </div>

    <TvConfirmDialog
      :open="removingViewer !== null"
      :title="`Remove ${removingViewer?.username ?? ''} from this TV?`"
      description="They can add themselves again with a code."
      primary-label="Cancel"
      secondary-label="Remove from this TV"
      :secondary-danger="true"
      secondary-icon="i-lucide-trash-2"
      @primary="cancelRemove"
      @back="cancelRemove"
      @secondary="confirmRemove"
    />
  </TvScreen>
</template>
