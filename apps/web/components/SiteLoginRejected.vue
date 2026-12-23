<script setup lang="ts">
import type { LoginRejection } from '~/lib/sites';

defineProps<{ rejection: LoginRejection }>();
</script>

<template>
  <UAlert role="alert" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="rejection.title" :ui="{ title: 'wrap-anywhere' }">
    <template #description>
      <p v-if="rejection.siteMessage" class="wrap-anywhere">The site says: “{{ rejection.siteMessage }}”</p>
      <p>{{ rejection.advice }}</p>
    </template>
  </UAlert>
</template>
