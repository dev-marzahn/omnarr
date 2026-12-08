<script setup lang="ts">
import { languageName, PREFERRED_LANGUAGES, type PreferredLanguage, type ShowSubtitles } from '@omnarr/contracts';

import type { FocusZone } from '~/lib/focus';
import { SHOW_SUBTITLES_OPTIONS } from '~/lib/playbackLanguages';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const { error, draft, saving, saveError, persist } = usePlaybackLanguages(() => props.open);
const container = ref<HTMLElement | null>(null);

const toggleLanguage = (list: PreferredLanguage[], lang: PreferredLanguage): PreferredLanguage[] =>
  list.includes(lang) ? list.filter((item) => item !== lang) : [...list, lang];

function toggleAudio(lang: PreferredLanguage) {
  void persist({ ...draft.value, audioLanguages: toggleLanguage(draft.value.audioLanguages, lang) });
}

function toggleSubtitle(lang: PreferredLanguage) {
  void persist({ ...draft.value, subtitleLanguages: toggleLanguage(draft.value.subtitleLanguages, lang) });
}

function pickShowSubtitles(value: ShowSubtitles) {
  void persist({ ...draft.value, showSubtitles: value });
}

const zones = computed<FocusZone[]>(() => {
  if (!props.open) return [];
  return [
    {
      id: 'subtitles-mode',
      orientation: 'vertical',
      items: SHOW_SUBTITLES_OPTIONS.map((opt) => ({ id: opt.value })),
    },
    {
      id: 'audio-langs',
      orientation: 'vertical',
      items: PREFERRED_LANGUAGES.map((lang) => ({ id: lang })),
    },
    {
      id: 'sub-langs',
      orientation: 'vertical',
      items: PREFERRED_LANGUAGES.map((lang) => ({ id: lang })),
    },
  ];
});

const scope = useFocusScope({
  active: computed(() => props.open),
  zones,
  container,
  initial: () => ({ zoneId: 'subtitles-mode', itemId: draft.value.showSubtitles }),
  onEdge(zoneId, _itemId, direction) {
    const order = ['subtitles-mode', 'audio-langs', 'sub-langs'];
    const idx = order.indexOf(zoneId);
    if (direction === 'right' && idx < order.length - 1) {
      const nextZone = zones.value[idx + 1];
      const first = nextZone?.items[0];
      if (nextZone && first) return { zoneId: nextZone.id, itemId: first.id };
    }
    if (direction === 'left' && idx > 0) {
      const prevZone = zones.value[idx - 1];
      const first = prevZone?.items[0];
      if (prevZone && first) return { zoneId: prevZone.id, itemId: first.id };
    }
    return undefined;
  },
  onSelect(zoneId, itemId) {
    if (zoneId === 'subtitles-mode') pickShowSubtitles(itemId as ShowSubtitles);
    else if (zoneId === 'audio-langs') toggleAudio(itemId as PreferredLanguage);
    else if (zoneId === 'sub-langs') toggleSubtitle(itemId as PreferredLanguage);
    return true;
  },
  onBack() {
    emit('close');
    return true;
  },
  onFocusChange(_zoneId, _itemId, el) {
    scrollTvElementIntoView(el, 'nearest', 'nearest');
  },
});
</script>

<template>
  <div v-if="open" ref="container" class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 px-[var(--tv-safe-x)] py-[var(--tv-safe-y)]">
    <div class="flex max-h-full w-full max-w-[96rem] flex-col gap-[2rem] rounded-2xl bg-slate-900 p-[3rem] shadow-2xl">
      <div class="flex items-center justify-between gap-[1.5rem]">
        <h2 class="text-[length:var(--tv-text-dialog)] font-bold text-white">Playback languages</h2>
        <span v-if="saveError" class="text-[length:var(--tv-text-min)] text-red-300">Your languages couldn't be saved. Try again.</span>
        <span v-else-if="saving" class="text-[length:var(--tv-text-min)] text-slate-400">Saving…</span>
      </div>
      <p v-if="error" class="text-[length:var(--tv-text-body)] text-red-300">Your languages couldn't be loaded.</p>
      <div v-else class="grid min-h-0 flex-1 grid-cols-3 gap-[2.5rem] overflow-hidden">
        <div class="flex min-h-0 flex-col gap-[1rem]">
          <h3 class="text-[length:var(--tv-text-row)] font-semibold text-slate-300">Show subtitles</h3>
          <div class="tv-no-scrollbar flex flex-col gap-[0.5rem] overflow-y-auto p-1">
            <button
              v-for="opt in SHOW_SUBTITLES_OPTIONS"
              :key="opt.value"
              :ref="(el) => scope.register('subtitles-mode', opt.value, el)"
              type="button"
              class="tv-menu-item justify-between"
              :data-current="draft.showSubtitles === opt.value"
              @click="pickShowSubtitles(opt.value)"
            >
              <span class="truncate">{{ opt.label }}</span>
              <UIcon v-if="draft.showSubtitles === opt.value" name="i-lucide-check" class="size-[2rem] shrink-0" />
            </button>
          </div>
        </div>

        <div class="flex min-h-0 flex-col gap-[1rem]">
          <h3 class="text-[length:var(--tv-text-row)] font-semibold text-slate-300">Audio</h3>
          <div class="tv-no-scrollbar flex flex-col gap-[0.5rem] overflow-y-auto p-1">
            <button
              v-for="lang in PREFERRED_LANGUAGES"
              :key="lang"
              :ref="(el) => scope.register('audio-langs', lang, el)"
              type="button"
              class="tv-menu-item justify-between"
              :data-current="draft.audioLanguages.includes(lang)"
              @click="toggleAudio(lang)"
            >
              <span class="truncate">{{ languageName(lang) }}</span>
              <UIcon v-if="draft.audioLanguages.includes(lang)" name="i-lucide-check" class="size-[2rem] shrink-0" />
            </button>
          </div>
        </div>

        <div class="flex min-h-0 flex-col gap-[1rem]">
          <h3 class="text-[length:var(--tv-text-row)] font-semibold text-slate-300">Subtitles</h3>
          <div class="tv-no-scrollbar flex flex-col gap-[0.5rem] overflow-y-auto p-1">
            <button
              v-for="lang in PREFERRED_LANGUAGES"
              :key="lang"
              :ref="(el) => scope.register('sub-langs', lang, el)"
              type="button"
              class="tv-menu-item justify-between"
              :data-current="draft.subtitleLanguages.includes(lang)"
              @click="toggleSubtitle(lang)"
            >
              <span class="truncate">{{ languageName(lang) }}</span>
              <UIcon v-if="draft.subtitleLanguages.includes(lang)" name="i-lucide-check" class="size-[2rem] shrink-0" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
