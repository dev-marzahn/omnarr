<script setup lang="ts">
import { downloadsHere } from '~/lib/offline/here';
import { PLAYER_HOME } from '~/lib/shells';
import { VIEWER_LIBRARY } from '~/lib/viewerRoutes';

const route = useRoute();
const nav = computed(() => [
  { label: 'Home', icon: 'i-lucide-house', to: PLAYER_HOME, active: route.path === PLAYER_HOME },
  { label: 'Library', icon: 'i-lucide-library', to: VIEWER_LIBRARY },
]);
const role = useRole();
const admin = useShellSwitch('admin');
if (downloadsHere()) useOffline();
</script>

<template>
  <div class="min-h-svh flex flex-col">
    <header class="sticky top-0 z-30 border-b border-default bg-default/85 backdrop-blur">
      <div class="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
        <NuxtLink :to="PLAYER_HOME" class="shrink-0" aria-label="omnarr">
          <AppMark icon-only class="sm:hidden" />
          <AppMark class="max-sm:hidden" />
        </NuxtLink>
        <UNavigationMenu :items="nav" class="me-auto min-w-0" :ui="{ linkLeadingIcon: 'max-sm:hidden' }" />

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
