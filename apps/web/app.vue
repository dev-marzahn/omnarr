<script setup lang="ts">
import { layoutForRoute } from '~/lib/shells';

const route = useRoute();
const isTv = useTv();
const layout = computed(() => layoutForRoute(route.meta.layout as string | false | undefined, isTv.value));
</script>

<template>
  <UApp>
    <NuxtLayout :name="layout">
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
