<script setup lang="ts">
import type { Role } from '@omnarr/contracts';

defineProps<{
  role: Role | null;
  title: string;
}>();
</script>

<template>
  <NuxtLayout v-if="role" :name="role === 'admin' ? 'default' : 'player'">
    <UDashboardPanel v-if="role === 'admin'">
      <template #header>
        <PageHeader :title="title" />
      </template>
      <template #body>
        <PageBody>
          <slot />
        </PageBody>
      </template>
    </UDashboardPanel>
    <div v-else class="mx-auto flex w-full max-w-3xl flex-col gap-4 sm:gap-6">
      <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ title }}</h1>
      <slot />
    </div>
  </NuxtLayout>
</template>
