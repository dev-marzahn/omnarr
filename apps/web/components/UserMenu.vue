<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui';

import { accountItems, avatarOnly, ROLE_LABEL, type UserMenuPlacement } from '~/lib/userMenu';

const props = defineProps<{ placement: UserMenuPlacement }>();

const { $auth } = useNuxtApp();
const session = $auth.useSession();
const role = useRole();
const colorMode = useColorMode();
const name = computed(() => {
  const user = session.value.data?.user as { username?: string | null; name?: string } | undefined;
  return user?.username ?? user?.name ?? '';
});
const compact = computed(() => avatarOnly(props.placement));
const inBar = computed(() => props.placement === 'bar');
const languagesOpen = ref(false);

const MODES = [
  { value: 'system', label: 'System', icon: 'i-lucide-monitor' },
  { value: 'light', label: 'Light', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'Dark', icon: 'i-lucide-moon' },
] as const;

async function signOut() {
  await $auth.signOut();
  await navigateTo('/login');
}

const items = computed<DropdownMenuItem[][]>(() => [
  [{ type: 'label', label: `Signed in as ${name.value}` }],
  [
    ...accountItems(role.value),
    { label: 'Playback languages', icon: 'i-lucide-languages', onSelect: () => (languagesOpen.value = true) },
    {
      label: 'Appearance',
      icon: colorMode.value === 'dark' ? 'i-lucide-moon' : 'i-lucide-sun',
      children: MODES.map((mode) => ({
        label: mode.label,
        icon: mode.icon,
        type: 'checkbox' as const,
        checked: colorMode.preference === mode.value,
        onSelect: (e: Event) => {
          e.preventDefault();
          colorMode.preference = mode.value;
        },
      })),
    },
  ],
  [{ label: 'Sign out', icon: 'i-lucide-log-out', onSelect: signOut }],
]);
</script>

<template>
  <UDropdownMenu
    :items="items"
    :content="{ align: inBar ? 'end' : 'center', collisionPadding: 12 }"
    :ui="{ content: compact ? 'w-48' : 'w-(--reka-dropdown-menu-trigger-width)' }"
  >
    <UButton
      color="neutral"
      variant="ghost"
      :block="!inBar"
      :square="compact"
      class="data-[state=open]:bg-elevated"
      :class="inBar ? 'rounded-full' : ''"
      :aria-label="compact ? `User menu: ${name}` : undefined"
      :trailing-icon="compact ? undefined : 'i-lucide-chevrons-up-down'"
      :ui="{ trailingIcon: 'text-dimmed ms-auto' }"
    >
      <UAvatar :text="name.slice(0, 1).toUpperCase()" :size="inBar ? 'sm' : 'xs'" />
      <span v-if="!compact" class="min-w-0 text-start leading-tight">
        <span class="block truncate font-medium text-highlighted">{{ name }}</span>
        <span v-if="role" class="block text-xs text-muted">{{ ROLE_LABEL[role] }}</span>
      </span>
    </UButton>
  </UDropdownMenu>
  <PlaybackLanguagesModal v-model:open="languagesOpen" />
</template>
