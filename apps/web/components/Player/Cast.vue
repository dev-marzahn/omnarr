<script setup lang="ts">
import type { TitleCastMember } from '@omnarr/contracts';

import { mediaUrl } from '~/lib/media';
import { castCharacter } from '~/lib/titleDetails';

defineProps<{ cast: TitleCastMember[] }>();
const { convex } = useUrls();
</script>

<template>
  <PlayerRow v-if="cast.length" v-slot="{ item }" title="Cast" :items="cast" shape="person">
    <div class="flex min-w-0 flex-col items-center gap-2 text-center">
      <UAvatar :src="item.photoUrl && mediaUrl(item.photoUrl, convex)" :alt="item.name" class="size-20 text-xl sm:size-24" />
      <div class="w-full min-w-0">
        <p class="line-clamp-2 text-sm font-semibold text-highlighted">{{ item.name }}</p>
        <p v-if="item.character" class="line-clamp-2 text-xs text-muted">{{ castCharacter(item.character) }}</p>
      </div>
    </div>
  </PlayerRow>
</template>
