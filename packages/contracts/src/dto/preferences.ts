import { z } from 'zod';

import { LanguageCode } from '../release.ts';

export const PreferredLanguage = LanguageCode.exclude(['multi']);
export type PreferredLanguage = z.infer<typeof PreferredLanguage>;

export const PREFERRED_LANGUAGES: readonly PreferredLanguage[] = PreferredLanguage.options;

const languageList = z.array(PreferredLanguage).refine((languages) => new Set(languages).size === languages.length, 'Each language is listed once.');

export const ShowSubtitles = z.enum(['whenAudioUnlisted', 'always', 'never']);
export type ShowSubtitles = z.infer<typeof ShowSubtitles>;

export const ViewerPreferences = z
  .object({
    audioLanguages: languageList,
    subtitleLanguages: languageList,
    showSubtitles: ShowSubtitles,
  })
  .strict();
export type ViewerPreferences = z.infer<typeof ViewerPreferences>;

export const noPreferences = (): ViewerPreferences => ({ audioLanguages: [], subtitleLanguages: [], showSubtitles: 'whenAudioUnlisted' });
