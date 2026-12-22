<script setup lang="ts">
import type { FocusZone } from '~/lib/focus';

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description: string;
    primaryLabel: string;
    primaryBusy?: boolean;
    secondaryLabel?: string;
    secondaryDanger?: boolean;
    secondaryIcon?: string;
    letBackExit?: boolean;
  }>(),
  {
    secondaryLabel: undefined,
    secondaryDanger: false,
    secondaryIcon: undefined,
    letBackExit: false,
  },
);

const emit = defineEmits<{
  primary: [];
  secondary: [];
  back: [];
}>();

const { icons } = useAppConfig().ui;
const container = ref<HTMLElement | null>(null);

const zones = computed<FocusZone[]>(() => [
  {
    id: 'dialog',
    orientation: 'horizontal',
    items: props.secondaryLabel ? [{ id: 'primary' }, { id: 'secondary' }] : [{ id: 'primary' }],
  },
]);

const scope = useFocusScope({
  active: computed(() => props.open),
  zones,
  container,
  initial: () => ({ zoneId: 'dialog', itemId: 'primary' }),
  onSelect(_zoneId, itemId) {
    if (itemId === 'primary') emit('primary');
    else if (itemId === 'secondary') emit('secondary');
    return true;
  },
  onBack() {
    if (props.letBackExit) return false;
    emit('back');
    return true;
  },
});

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      void nextTick(() => scope.focusTarget({ zoneId: 'dialog', itemId: 'primary' }));
    }
  },
);
</script>

<template>
  <div
    v-if="open"
    ref="container"
    role="dialog"
    aria-modal="true"
    :aria-label="title"
    class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/80 px-[6rem]"
  >
    <div class="w-full max-w-[52rem] rounded-[1.25rem] border border-slate-800 bg-slate-900 p-[3.5rem] shadow-2xl">
      <h2 class="text-[3rem] font-bold leading-tight text-white">
        {{ title }}
      </h2>
      <p class="mt-[1.25rem] text-[1.75rem] leading-relaxed text-slate-300">
        {{ description }}
      </p>
      <div class="mt-[3rem] flex items-center gap-[1.5rem]">
        <button
          :ref="(el) => scope.register('dialog', 'primary', el)"
          type="button"
          data-tv-dialog="primary"
          class="tv-btn min-w-[14rem]"
          :aria-busy="primaryBusy"
          @click="emit('primary')"
        >
          <UIcon v-if="primaryBusy" :name="icons.loading" class="size-[2rem] animate-spin" />
          {{ primaryLabel }}
        </button>
        <button
          v-if="secondaryLabel"
          :ref="(el) => scope.register('dialog', 'secondary', el)"
          type="button"
          data-tv-dialog="secondary"
          class="tv-btn"
          :class="secondaryDanger ? 'text-red-300' : ''"
          @click="emit('secondary')"
        >
          <UIcon v-if="secondaryIcon" :name="secondaryIcon" class="size-[2rem]" />
          {{ secondaryLabel }}
        </button>
      </div>
    </div>
  </div>
</template>
