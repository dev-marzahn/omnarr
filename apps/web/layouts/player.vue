<script setup lang="ts">
import { downloadsHere } from '~/lib/offline/here';
import { PLAYER_HOME } from '~/lib/shells';
import { ON_THIS_PHONE, VIEWER_LIBRARY } from '~/lib/viewerRoutes';

const route = useRoute();
const hasDownloads = downloadsHere();
const WORDS_ONLY_ON_PHONES = { linkLeadingIcon: 'max-sm:hidden' };
const ICON_ON_NARROW_PHONES = { linkLeadingIcon: 'min-[22.5rem]:max-sm:hidden', linkLabel: 'max-[22.5rem]:sr-only' };
const nav = computed(() => [
  { label: 'Home', icon: 'i-lucide-house', to: PLAYER_HOME, active: route.path === PLAYER_HOME, ui: WORDS_ONLY_ON_PHONES },
  { label: 'Library', icon: 'i-lucide-library', to: VIEWER_LIBRARY, ui: WORDS_ONLY_ON_PHONES },
  ...(hasDownloads ? [{ label: 'On this phone', icon: 'i-lucide-smartphone', to: ON_THIS_PHONE, ui: ICON_ON_NARROW_PHONES }] : []),
]);
const role = useRole();
const admin = useShellSwitch('admin');
if (hasDownloads) useOffline();
</script>

<template>
  <div class="min-h-svh flex flex-col">
    <header class="sticky top-0 z-30 border-b border-default bg-default/85 backdrop-blur">
      <div class="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
        <NuxtLink v-if="!hasDownloads" :to="PLAYER_HOME" class="shrink-0" aria-label="omnarr">
          <AppMark icon-only class="sm:hidden" />
          <AppMark class="max-sm:hidden" />
        </NuxtLink>
        <UNavigationMenu :items="nav" class="me-auto min-w-0" :class="hasDownloads && '-ms-2.5'" />

        <UButton
          v-if="role === 'admin'"
          :to="admin"
          icon="i-lucide-sliders-horizontal"
          label="Admin"
          color="neutral"
          variant="outline"
          :ui="{ base: 'max-sm:p-1.5', label: 'max-sm:sr-only' }"
        />
        <UserMenu placement="bar" />
      </div>
    </header>
    <main class="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
      <slot />
    </main>
  </div>
</template>
