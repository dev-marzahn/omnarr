<script setup lang="ts">
import type { ServerStart } from '~/lib/serverStart';
import { displayServerHost } from '~/lib/tvCodePoller';

const props = defineProps<{ start: ServerStart }>();

const TITLE = "Can't reach omnarr";
const address = displayServerHost(window.location.origin);

const tv = useTvDocument();
const { canChangeServer, changeServer } = useDeviceActions();
const { icons } = useAppConfig().ui;

const screen = computed(() => props.start.screen.value);
const message = computed(() => (screen.value.kind === 'message' ? screen.value : undefined));
const description = computed(() => {
  const answer = message.value?.stillDown ? "still doesn't answer" : "doesn't answer";
  return `omnarr at ${address} ${answer}. It may be starting up. If this lasts, check that omnarr is running on the server.`;
});
const buttonLabel = computed(() => (message.value?.trying ? 'Trying…' : 'Try again'));
</script>

<template>
  <TvScreen v-if="tv">
    <div v-if="screen.kind === 'connecting'" class="fixed inset-0 flex flex-col items-center justify-center gap-[2rem]">
      <span class="grid size-[6rem] place-items-center rounded-[1.5rem] bg-white text-slate-950">
        <UIcon name="i-lucide-play" class="size-[3.5rem]" />
      </span>
      <p class="flex items-center gap-[1rem] text-[1.75rem] text-slate-300">
        <UIcon :name="icons.loading" class="size-[2rem] animate-spin" />
        Connecting to omnarr…
      </p>
    </div>
    <TvConfirmDialog
      :open="message !== undefined"
      :title="TITLE"
      :description="description"
      :primary-label="buttonLabel"
      :primary-busy="message?.trying"
      :secondary-label="canChangeServer() ? 'Change server' : undefined"
      let-back-exit
      @primary="start.tryAgain"
      @secondary="changeServer"
    />
  </TvScreen>

  <div v-else-if="screen.kind === 'connecting'" class="fixed inset-0 flex flex-col items-center justify-center gap-4">
    <span class="grid size-12 place-items-center rounded-xl bg-inverted text-inverted">
      <UIcon name="i-lucide-play" class="size-7" />
    </span>
    <p class="flex items-center gap-2 text-sm text-muted">
      <UIcon :name="icons.loading" class="size-4 animate-spin" />
      Connecting to omnarr…
    </p>
  </div>

  <div v-else-if="message" class="fixed inset-0 flex overflow-y-auto p-4">
    <UEmpty
      role="alert"
      size="lg"
      icon="i-lucide-unplug"
      :title="TITLE"
      :description="description"
      class="m-auto w-full max-w-[420px]"
      :ui="{ description: 'wrap-anywhere' }"
    >
      <template #actions>
        <UButton
          size="lg"
          class="min-w-28 justify-center"
          :label="buttonLabel"
          :icon="message.trying ? icons.loading : undefined"
          :aria-disabled="message.trying ? 'true' : undefined"
          :ui="{ leadingIcon: 'animate-spin' }"
          @click="start.tryAgain"
        />
      </template>
    </UEmpty>
  </div>
</template>
