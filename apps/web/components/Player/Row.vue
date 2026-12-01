<script setup lang="ts" generic="T">
const props = defineProps<{ title: string; items: T[]; shape: 'still' | 'poster' | 'person'; seeAll?: string }>();
defineSlots<{ default(props: { item: T }): unknown }>();

const BASIS = {
  still: 'basis-[77%] sm:basis-1/3 lg:basis-1/4',
  poster: 'basis-[38.5%] sm:basis-1/5 lg:basis-1/7',
  person: 'basis-[28%] sm:basis-1/6 lg:basis-1/8',
} as const;

const carousel = useTemplateRef('carousel');
const canPrev = ref(false);
const canNext = ref(false);
const api = computed(() => carousel.value?.emblaApi);

function sync() {
  canPrev.value = api.value?.canScrollPrev() ?? false;
  canNext.value = api.value?.canScrollNext() ?? false;
}

watch(
  api,
  (embla) => {
    if (!embla) return;
    sync();
    embla.on('select', sync).on('reInit', sync).on('resize', sync);
  },
  { immediate: true },
);
watch(
  () => props.items.length,
  () => nextTick(sync),
);
</script>

<template>
  <section class="space-y-3">
    <div class="flex items-center gap-3">
      <h2 class="me-auto text-lg font-semibold text-highlighted">{{ title }}</h2>
      <UButton v-if="seeAll" :to="seeAll" label="See all" color="neutral" variant="link" trailing-icon="i-lucide-chevron-right" />
      <div class="hidden gap-2 sm:flex">
        <UButton
          icon="i-lucide-chevron-left"
          color="neutral"
          variant="outline"
          class="rounded-full"
          :aria-label="`Back in ${title}`"
          :disabled="!canPrev"
          @click="api?.scrollPrev()"
        />
        <UButton
          icon="i-lucide-chevron-right"
          color="neutral"
          variant="outline"
          class="rounded-full"
          :aria-label="`More in ${title}`"
          :disabled="!canNext"
          @click="api?.scrollNext()"
        />
      </div>
    </div>
    <UCarousel
      ref="carousel"
      v-slot="{ item }"
      :items="items"
      align="start"
      contain-scroll="trimSnaps"
      slides-to-scroll="auto"
      class="-mx-4 sm:mx-0"
      :ui="{ viewport: 'max-sm:px-4', container: '-ms-3 sm:-ms-4', item: `ps-3 sm:ps-4 ${BASIS[shape]}` }"
    >
      <slot :item="item as T" />
    </UCarousel>
  </section>
</template>
