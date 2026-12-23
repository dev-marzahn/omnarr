<script setup lang="ts">
import type { SiteDefinitionRow } from '@omnarr/contracts';

import { typeLabel } from '~/lib/sites';

defineProps<{ site: SiteDefinitionRow }>();
</script>

<template>
  <span class="flex items-center gap-2">
    <span class="font-medium text-highlighted truncate">{{ site.name }}</span>
    <span class="shrink-0 text-xs text-muted">{{ site.language }} · {{ typeLabel(site.type) }}</span>
    <slot />
  </span>
</template>
