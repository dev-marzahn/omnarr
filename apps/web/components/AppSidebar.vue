<script setup lang="ts">
import { api } from '@omnarr/backend/api';

import { activeNav, navBadges, sidebarItems } from '~/lib/nav';
import { ADMIN_HOME } from '~/lib/shells';

const route = useRoute();
const workKind = usePageWorkKind();
const { data: scan } = useQuery(api.api.scan.status, {});
const { data: system } = useQuery(api.api.system.status, {});
// The Issues badge counts Needs action and System.
const { data: issues } = useQuery(api.api.issues.counts, {});
const badges = computed(() => navBadges({ untracked: scan.value?.untracked, system: system.value, issues: issues.value }));
const items = computed(() =>
  sidebarItems(activeNav({ path: route.path, query: route.query }, workKind.value), badges.value).map((item) => ({
    ...item,
    chip: item.key === 'system' && badges.value.systemDot ? { color: badges.value.systemDot } : undefined,
  })),
);
const jellyfin = useJellyfinAddress();
const open = ref(false);
const watchTarget = useShellSwitch('player');
</script>

<template>
  <UDashboardSidebar
    id="app"
    v-model:open="open"
    collapsible
    :default-size="15"
    :min-size="15"
    :max-size="15"
    :collapsed-size="4"
    mode="slideover"
    :ui="{ footer: 'flex-col items-stretch gap-1 border-t border-default py-3', body: 'gap-1' }"
  >
    <template #header="{ collapsed }">
      <NuxtLink :to="ADMIN_HOME" class="min-w-0" :class="collapsed ? 'mx-auto' : ''" aria-label="omnarr">
        <AppMark :icon-only="collapsed" />
      </NuxtLink>
    </template>

    <template #default="{ collapsed }">
      <UNavigationMenu :items="items" orientation="vertical" :collapsed="collapsed" tooltip popover highlight :ui="{ list: 'gap-0.5' }" />
    </template>

    <template #footer="{ collapsed }">
      <UTooltip text="Watch" :disabled="!collapsed">
        <UButton
          :to="watchTarget"
          icon="i-lucide-tv-minimal-play"
          :label="collapsed ? undefined : 'Watch'"
          aria-label="Watch"
          color="neutral"
          variant="outline"
          :block="!collapsed"
          :square="collapsed"
          :class="collapsed ? 'mx-auto' : 'justify-start'"
        />
      </UTooltip>
      <UNavigationMenu
        :items="[{ label: 'Open Jellyfin', icon: 'i-lucide-external-link', to: jellyfin, target: '_blank' }]"
        orientation="vertical"
        :collapsed="collapsed"
        tooltip
        :external-icon="false"
      />
      <UserMenu :placement="collapsed ? 'rail' : 'sidebar'" />
    </template>
  </UDashboardSidebar>
</template>
