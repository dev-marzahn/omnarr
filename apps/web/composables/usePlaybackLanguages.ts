import { api } from '@omnarr/backend/api';
import { noPreferences, type ViewerPreferences } from '@omnarr/contracts';

const clonePreferences = (prefs: ViewerPreferences): ViewerPreferences => ({
  audioLanguages: [...prefs.audioLanguages],
  subtitleLanguages: [...prefs.subtitleLanguages],
  showSubtitles: prefs.showSubtitles,
});

export function usePlaybackLanguages(open: MaybeRefOrGetter<boolean>) {
  const { data: saved, error } = useQuery(api.api.preferences.get, () => (toValue(open) ? {} : 'skip'));
  const saveMutation = useMutation(api.api.preferences.save);

  const draft = ref<ViewerPreferences>(noPreferences());
  const saving = ref(false);
  const saveError = ref(false);

  watch(
    () => toValue(open),
    (isOpen) => {
      saveError.value = false;
      if (isOpen && saved.value) draft.value = clonePreferences(saved.value);
    },
    { immediate: true },
  );

  watch(saved, (prefs, before) => {
    if (toValue(open) && prefs && before === undefined) draft.value = clonePreferences(prefs);
  });

  async function persist(next: ViewerPreferences): Promise<boolean> {
    const previous = draft.value;
    draft.value = next;
    saving.value = true;
    saveError.value = false;
    try {
      await saveMutation(next);
      return true;
    } catch {
      draft.value = previous;
      saveError.value = true;
      return false;
    } finally {
      saving.value = false;
    }
  }

  return { saved, error, draft, saving, saveError, persist };
}
