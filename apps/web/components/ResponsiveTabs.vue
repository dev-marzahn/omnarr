<script setup lang="ts">
export type TabItem = { value: string; label: string; icon?: string; count?: number | string; color?: 'error' | 'warning' | 'neutral' };

const props = withDefaults(defineProps<{ items: TabItem[]; variant?: 'link' | 'pill'; selectIcon?: string; to?: (value: string) => string }>(), {
  variant: 'link',
  selectIcon: undefined,
  to: undefined,
});

const model = defineModel<string>();
function select(value: string | number) {
  const v = String(value);
  if (props.to) void navigateTo(props.to(v));
  else model.value = v;
}

const tabs = computed(() =>
  props.items.map((item) => ({
    value: item.value,
    label: props.variant === 'pill' && item.count !== undefined ? `${item.label} ${item.count}` : item.label,
    icon: props.variant === 'link' ? item.icon : undefined,
    badge:
      props.variant === 'link' && item.count !== undefined && item.count !== 0
        ? { label: String(item.count), size: 'sm' as const, color: item.color ?? ('neutral' as const), variant: 'subtle' as const }
        : undefined,
  })),
);
const options = computed(() =>
  props.items.map((item) => ({ value: item.value, label: item.count !== undefined ? `${item.label} · ${item.count}` : item.label, icon: item.icon })),
);
const current = computed(() => props.items.find((item) => item.value === model.value));
</script>

<template>
  <div class="min-w-0">
    <UTabs
      :model-value="model"
      :items="tabs"
      :content="false"
      :variant="variant"
      :size="variant === 'pill' ? 'sm' : 'md'"
      class="hidden sm:flex"
      :ui="variant === 'link' ? { list: 'border-b-0', trigger: 'py-3' } : undefined"
      @update:model-value="select"
    />
    <USelect
      :model-value="model"
      :items="options"
      :icon="selectIcon ?? current?.icon"
      class="sm:hidden w-full"
      :class="variant === 'link' ? 'my-2' : ''"
      :aria-label="variant === 'pill' ? 'Filter' : 'Tab'"
      @update:model-value="select"
    />
  </div>
</template>
