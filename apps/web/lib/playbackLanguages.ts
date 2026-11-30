import { languageName, PREFERRED_LANGUAGES, type PreferredLanguage, type ShowSubtitles } from '@omnarr/contracts';

export type LanguageOption = { label: string; value: PreferredLanguage };

export const SHOW_SUBTITLES_OPTIONS: { label: string; value: ShowSubtitles }[] = [
  { label: "When the audio isn't in my languages", value: 'whenAudioUnlisted' },
  { label: 'Always', value: 'always' },
  { label: 'Never', value: 'never' },
];

export const LANGUAGE_LISTS = {
  audio: { title: 'Audio', description: 'Plays the first of these the title has.', empty: 'None yet: each title plays its own default audio.' },
  subtitles: { title: 'Subtitles', description: 'Shows the first of these the title has.', empty: 'None yet: subtitles show only for foreign dialogue.' },
} as const;

export const addableLanguages = (listed: readonly PreferredLanguage[]): LanguageOption[] =>
  PREFERRED_LANGUAGES.filter((language) => !listed.includes(language))
    .map((language) => ({ label: languageName(language), value: language }))
    .sort((a, b) => a.label.localeCompare(b.label));

export const removed = (listed: readonly PreferredLanguage[], index: number): PreferredLanguage[] => listed.filter((_, at) => at !== index);

export function moved(listed: readonly PreferredLanguage[], index: number, by: -1 | 1): PreferredLanguage[] {
  const upper = Math.min(index, index + by);
  return [...listed.slice(0, upper), ...listed.slice(upper, upper + 2).reverse(), ...listed.slice(upper + 2)];
}
