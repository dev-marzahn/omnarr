<script setup lang="ts">
import type { FocusZone } from '~/lib/focus';
import { PLAYER_HOME } from '~/lib/shells';
import { sessionUserDisplayName, type TvMenuId } from '~/lib/tv';
import { TV_CODE_PATH, TV_PIN_PATH, TV_WHO_PATH } from '~/lib/tvSignIn';
import { VIEWER_LIBRARY } from '~/lib/viewerRoutes';

const route = useRoute();
const { $auth } = useNuxtApp();
const session = $auth.useSession();
const menu = useTvMenu();
const deviceStore = useDeviceStore();
const { token: deviceToken } = useDeviceToken();
const { data: deviceViewers } = useDeviceViewers();
const { signOutCurrent } = useDeviceActions();

const name = computed(() => sessionUserDisplayName(session.value.data?.user));
const initial = computed(() => name.value.slice(0, 1).toUpperCase());

const hasRail = computed(() => route.path === PLAYER_HOME || route.path === VIEWER_LIBRARY);
const currentNavId = computed(() => (route.path === VIEWER_LIBRARY ? 'library' : 'home'));

const confirmSignOut = ref(false);
const languagesOpen = ref(false);
const menuContainer = ref<HTMLElement | null>(null);
const confirmContainer = ref<HTMLElement | null>(null);

type MenuEntry = { id: TvMenuId; label: string; icon: string; section: 'nav' | 'viewer'; action: () => void };

const menuItems: readonly MenuEntry[] = [
  {
    id: 'home',
    label: 'Home',
    icon: 'i-lucide-house',
    section: 'nav',
    action: () => {
      menu.closeMenu();
      if (route.path !== PLAYER_HOME) void navigateTo(PLAYER_HOME);
    },
  },
  {
    id: 'library',
    label: 'Library',
    icon: 'i-lucide-library',
    section: 'nav',
    action: () => {
      menu.closeMenu();
      if (route.path !== VIEWER_LIBRARY) void navigateTo(VIEWER_LIBRARY);
    },
  },
  {
    id: 'languages',
    label: 'Playback languages',
    icon: 'i-lucide-languages',
    section: 'viewer',
    action: () => {
      languagesOpen.value = true;
    },
  },
  {
    id: 'pin',
    label: 'TV PIN',
    icon: 'i-lucide-lock',
    section: 'viewer',
    action: () => {
      menu.closeMenu();
      void navigateTo(`${TV_PIN_PATH}?mode=manage&returnTo=${encodeURIComponent(route.fullPath)}`);
    },
  },
  {
    id: 'switchViewer',
    label: 'Switch Viewer',
    icon: 'i-lucide-users',
    section: 'viewer',
    action: () => {
      menu.closeMenu();
      void navigateTo(`${TV_WHO_PATH}?returnTo=${encodeURIComponent(route.fullPath)}`);
    },
  },
  {
    id: 'signOut',
    label: 'Sign out of this TV',
    icon: 'i-lucide-log-out',
    section: 'viewer',
    action: () => {
      confirmSignOut.value = true;
    },
  },
];

const navItems = menuItems.filter((item) => item.section === 'nav');
const viewerItems = computed(() =>
  menuItems.filter((item) => {
    if (item.section !== 'viewer') return false;
    if ((item.id === 'pin' || item.id === 'switchViewer') && !deviceToken.value) return false;
    return true;
  }),
);

const menuZones = computed<FocusZone[]>(() => [
  {
    id: 'menu',
    orientation: 'vertical',
    items: [...navItems, ...viewerItems.value].map((item) => ({ id: item.id })),
  },
]);

const confirmZones = computed<FocusZone[]>(() => [
  {
    id: 'confirm',
    orientation: 'horizontal',
    items: [{ id: 'cancel' }, { id: 'confirm' }],
  },
]);

async function performSignOut() {
  confirmSignOut.value = false;
  menu.open.value = false;
  if (deviceStore.getToken()) {
    const currentId = session.value.data?.user?.id;
    const remaining = (deviceViewers.value ?? []).filter((viewer) => viewer.id !== currentId);
    await signOutCurrent();
    await navigateTo(remaining.length > 0 ? `${TV_WHO_PATH}?focus=first` : TV_CODE_PATH, { replace: true });
    return;
  }
  await $auth.signOut();
  await navigateTo('/login');
}

const menuScope = useFocusScope({
  active: computed(() => menu.open.value && !confirmSignOut.value && !languagesOpen.value),
  zones: menuZones,
  container: menuContainer,
  initial: () => ({ zoneId: 'menu', itemId: currentNavId.value }),
  onEdge(_zoneId, _itemId, direction) {
    if (direction === 'right') {
      menu.closeMenu();
      return 'handled';
    }
    return undefined;
  },
  onSelect(_zoneId, itemId) {
    menuItems.find((item) => item.id === itemId)?.action();
    return true;
  },
  onBack() {
    menu.closeMenu();
    return true;
  },
});

const confirmScope = useFocusScope({
  active: computed(() => confirmSignOut.value),
  zones: confirmZones,
  container: confirmContainer,
  initial: () => ({ zoneId: 'confirm', itemId: 'cancel' }),
  onSelect(_zoneId, itemId) {
    if (itemId === 'cancel') {
      confirmSignOut.value = false;
      void nextTick(() => menuScope.focusTarget({ zoneId: 'menu', itemId: 'signOut' }));
    } else if (itemId === 'confirm') {
      void performSignOut();
    }
    return true;
  },
  onBack() {
    confirmSignOut.value = false;
    void nextTick(() => menuScope.focusTarget({ zoneId: 'menu', itemId: 'signOut' }));
    return true;
  },
});

watch(
  () => menu.open.value,
  (isOpen) => {
    if (isOpen) {
      void nextTick(() => menuScope.focusTarget({ zoneId: 'menu', itemId: currentNavId.value }));
    }
  },
);

function closeLanguages() {
  languagesOpen.value = false;
  void nextTick(() => menuScope.focusTarget({ zoneId: 'menu', itemId: 'languages' }));
}
</script>

<template>
  <div class="relative h-screen w-screen overflow-hidden bg-slate-950 text-slate-200" data-tv-layout="true">
    <aside
      v-if="hasRail"
      aria-label="Navigation rail"
      class="fixed inset-y-0 left-0 z-20 flex w-[var(--tv-rail-w)] flex-col items-center justify-between py-[var(--tv-safe-y)] pl-[var(--tv-safe-x)] pr-[1.5rem]"
    >
      <div class="flex flex-col items-center gap-[2.5rem]">
        <AppMark icon-only class="size-[3rem]" />
        <nav class="flex flex-col items-center gap-[1rem]" aria-label="TV navigation">
          <div
            class="grid size-[3.5rem] place-items-center rounded-xl transition-colors"
            :class="currentNavId === 'home' ? 'bg-slate-800 text-white' : 'text-slate-400'"
            aria-label="Home"
          >
            <UIcon name="i-lucide-house" class="size-[1.75rem]" />
          </div>
          <div
            class="grid size-[3.5rem] place-items-center rounded-xl transition-colors"
            :class="currentNavId === 'library' ? 'bg-slate-800 text-white' : 'text-slate-400'"
            aria-label="Library"
          >
            <UIcon name="i-lucide-library" class="size-[1.75rem]" />
          </div>
        </nav>
      </div>
      <div class="grid size-[3.5rem] place-items-center rounded-full bg-slate-800 text-[length:var(--tv-text-min)] font-semibold text-white" :aria-label="name">
        {{ initial }}
      </div>
    </aside>

    <main class="h-full w-full overflow-hidden" :class="hasRail ? 'pl-[var(--tv-rail-w)]' : ''">
      <slot />
    </main>

    <div
      v-if="menu.open.value"
      class="fixed inset-0 z-30 bg-black/60 transition-opacity duration-[var(--tv-menu-duration)]"
      aria-hidden="true"
      @click="menu.closeMenu()"
    />
    <aside
      v-if="menu.open.value"
      ref="menuContainer"
      role="dialog"
      aria-label="Menu"
      class="fixed inset-y-0 left-0 z-40 flex w-[var(--tv-menu-w)] flex-col justify-between bg-slate-900/95 px-[3rem] py-[var(--tv-safe-y)] pl-[var(--tv-safe-x)] shadow-2xl backdrop-blur-md"
    >
      <div class="flex flex-col gap-[2rem]">
        <AppMark class="h-[2.75rem]" />
        <div class="flex flex-col gap-[0.5rem]">
          <button
            v-for="item in navItems"
            :key="item.id"
            :ref="(el) => menuScope.register('menu', item.id, el)"
            type="button"
            class="tv-menu-item"
            :data-current="currentNavId === item.id"
            @click="item.action()"
          >
            <UIcon :name="item.icon" class="size-[2rem] shrink-0" />
            <span>{{ item.label }}</span>
          </button>
        </div>

        <div class="border-t border-slate-800 pt-[1.5rem]">
          <div class="mb-[1rem] flex items-center gap-[1rem] px-[1.5rem]">
            <span class="grid size-[3rem] shrink-0 place-items-center rounded-full bg-slate-800 text-[length:var(--tv-text-min)] font-semibold text-white">
              {{ initial }}
            </span>
            <span class="truncate text-[length:var(--tv-text-row)] font-semibold text-white">{{ name }}</span>
          </div>
          <div class="flex flex-col gap-[0.5rem]">
            <button
              v-for="item in viewerItems"
              :key="item.id"
              :ref="(el) => menuScope.register('menu', item.id, el)"
              type="button"
              class="tv-menu-item"
              @click="item.action()"
            >
              <UIcon :name="item.icon" class="size-[2rem] shrink-0" />
              <span>{{ item.label }}</span>
            </button>
          </div>
        </div>
      </div>
    </aside>

    <div
      v-if="confirmSignOut"
      ref="confirmContainer"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="tv-signout-heading"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-[var(--tv-safe-x)] py-[var(--tv-safe-y)]"
    >
      <div class="w-full max-w-[46rem] space-y-[2rem] rounded-2xl bg-slate-900 p-[3rem] shadow-2xl">
        <div class="space-y-[0.75rem]">
          <h2 id="tv-signout-heading" class="text-[length:var(--tv-text-dialog)] font-bold text-white">Sign out of this TV?</h2>
          <p class="text-[length:var(--tv-text-body)] text-slate-300">{{ name }} is removed from this TV.</p>
        </div>
        <div class="flex items-center gap-[1.5rem]">
          <button :ref="(el) => confirmScope.register('confirm', 'cancel', el)" type="button" class="tv-btn flex-1" @click="confirmSignOut = false">
            Cancel
          </button>
          <button :ref="(el) => confirmScope.register('confirm', 'confirm', el)" type="button" class="tv-btn flex-1 text-red-300" @click="performSignOut">
            <UIcon name="i-lucide-log-out" class="size-[2rem] shrink-0" />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>

    <PlayerTvPlaybackLanguages :open="languagesOpen" @close="closeLanguages" />
  </div>
</template>
