<script setup lang="ts">
import { PIN_LENGTH } from '@omnarr/contracts';

import { PIN_ARRIVAL_KEY, pinDigitFromKey, pinKeypadZones, type PinKey } from '~/lib/tvPin';

const props = withDefaults(
  defineProps<{
    digitsLength: number;
    message?: string | null;
    disabled?: boolean;
    showClearButton?: boolean;
  }>(),
  {
    message: null,
    disabled: false,
    showClearButton: false,
  },
);

const emit = defineEmits<{
  digit: [value: string];
  delete: [];
  clearPin: [];
  back: [];
}>();

const { $heldKeys } = useNuxtApp();
const container = ref<HTMLElement | null>(null);

const zones = computed(() => pinKeypadZones({ disabled: props.disabled, showClearButton: props.showClearButton }));

function activateKey(key: PinKey) {
  if (props.disabled) return;
  if (key === 'delete') {
    emit('delete');
    return;
  }
  if (key === 'clear') {
    emit('clearPin');
    return;
  }
  emit('digit', key);
}

const scope = useFocusScope({
  active: computed(() => true),
  zones,
  container,
  initial: () => ({ zoneId: 'keypad', itemId: PIN_ARRIVAL_KEY }),
  onEdge(zoneId, itemId, direction) {
    if (zoneId === 'keypad' && itemId === '0' && direction === 'down' && props.showClearButton) {
      return { zoneId: 'clear', itemId: 'clear' };
    }
    if (zoneId === 'clear' && direction === 'up') {
      return { zoneId: 'keypad', itemId: '0' };
    }
    return undefined;
  },
  onSelect(_zoneId, itemId) {
    activateKey(itemId as PinKey);
    return true;
  },
  onBack() {
    emit('back');
    return true;
  },
});

function onDigitKeyDown(event: KeyboardEvent) {
  if (props.disabled || event.defaultPrevented || $heldKeys.isHeld(event)) return;
  const digit = pinDigitFromKey(event.key);
  if (!digit) return;
  event.preventDefault();
  emit('digit', digit);
}

onMounted(() => {
  window.addEventListener('keydown', onDigitKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onDigitKeyDown);
});

const digitRows: PinKey[][] = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
];
</script>

<template>
  <div ref="container" class="flex flex-col items-center">
    <div class="mt-[1.75rem] flex items-center gap-[1.5rem]" aria-label="PIN progress">
      <span
        v-for="index in PIN_LENGTH"
        :key="index"
        :data-tv-pin-dot="index <= digitsLength ? 'filled' : 'empty'"
        class="size-[1.75rem] rounded-full border-2 transition duration-150 ease-out motion-reduce:transition-none"
        :class="index <= digitsLength ? 'border-white bg-white' : 'border-slate-500 bg-transparent'"
      />
    </div>

    <div class="h-[4rem] flex items-center justify-center text-center">
      <p v-if="message" role="alert" class="text-[1.75rem] font-medium text-red-300 inline-flex items-center gap-[0.75rem]">
        <UIcon name="i-lucide-circle-alert" class="size-[2rem] text-red-400 shrink-0" />
        <span>{{ message }}</span>
      </p>
    </div>

    <div class="grid grid-cols-3 gap-[1rem]" :aria-disabled="disabled ? 'true' : undefined">
      <template v-for="row in digitRows" :key="row.join('-')">
        <button
          v-for="key in row"
          :key="key"
          :ref="(el) => scope.register('keypad', key, el)"
          type="button"
          :disabled="disabled"
          :data-tv-pin-key="key"
          :data-tv-focused="!disabled && scope.focusedItemId.value === key ? 'true' : undefined"
          class="tv-btn !w-[8.5rem] !h-[6.5rem] !px-0 !text-[2.25rem]"
          @click="activateKey(key)"
        >
          {{ key }}
        </button>
      </template>

      <div aria-hidden="true" class="w-[8.5rem] h-[6.5rem]" />

      <button
        :ref="(el) => scope.register('keypad', '0', el)"
        type="button"
        :disabled="disabled"
        data-tv-pin-key="0"
        :data-tv-focused="!disabled && scope.focusedItemId.value === '0' ? 'true' : undefined"
        class="tv-btn !w-[8.5rem] !h-[6.5rem] !px-0 !text-[2.25rem]"
        @click="activateKey('0')"
      >
        0
      </button>

      <button
        :ref="(el) => scope.register('keypad', 'delete', el)"
        type="button"
        :disabled="disabled"
        aria-label="Delete"
        data-tv-pin-key="delete"
        :data-tv-focused="!disabled && scope.focusedItemId.value === 'delete' ? 'true' : undefined"
        class="tv-btn !w-[8.5rem] !h-[6.5rem] !px-0"
        @click="activateKey('delete')"
      >
        <UIcon name="i-lucide-delete" class="size-[2.25rem]" />
      </button>
    </div>

    <button
      v-if="showClearButton"
      :ref="(el) => scope.register('clear', 'clear', el)"
      type="button"
      :disabled="disabled"
      data-tv-pin-key="clear"
      :data-tv-focused="!disabled && scope.focusedItemId.value === 'clear' ? 'true' : undefined"
      class="tv-btn mt-[1.75rem]"
      @click="activateKey('clear')"
    >
      Clear PIN
    </button>
  </div>
</template>
