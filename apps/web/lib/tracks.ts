import type { AudioStream, PreferredLanguage, SubtitleStream, ViewerPreferences } from '@omnarr/contracts';

export type AudioChoice = Pick<AudioStream, 'language' | 'default' | 'title'>;
export type SubtitleChoice = Pick<SubtitleStream, 'language' | 'default' | 'forced' | 'hearingImpaired'> & { format?: 'text' };

export type FileTracks<A extends AudioChoice, S extends SubtitleChoice> = { audio: readonly A[]; subtitles: readonly S[] };
export type PickedTracks<A extends AudioChoice, S extends SubtitleChoice> = { audio: A | null; subtitle: S | null };

type TrackLanguage = AudioChoice['language'];

const ENGLISH_COMMENTARY_TITLE = /commentary/i;

const isCommentary = (track: AudioChoice) => track.title !== undefined && ENGLISH_COMMENTARY_TITLE.test(track.title);

const knownLanguage = (language: TrackLanguage): PreferredLanguage | null =>
  language === undefined || language === 'und' || language === 'multi' ? null : language;

const firstPreferred = <T>(languages: readonly PreferredLanguage[], pickIn: (language: PreferredLanguage) => T | undefined): T | null => {
  for (const language of languages) {
    const pick = pickIn(language);
    if (pick !== undefined) return pick;
  }
  return null;
};

function pickAudio<A extends AudioChoice>(audio: readonly A[], languages: readonly PreferredLanguage[]): A | null {
  const listenable = audio.filter((track) => !isCommentary(track));
  const preferred = firstPreferred(languages, (language) => {
    const inLanguage = listenable.filter((track) => track.language === language);
    return inLanguage.find((track) => track.default) ?? inLanguage[0];
  });
  return preferred ?? audio.find((track) => track.default) ?? listenable[0] ?? audio[0] ?? null;
}

const pickFullSubtitle = <S extends SubtitleChoice>(subtitles: readonly S[], languages: readonly PreferredLanguage[]): S | null =>
  firstPreferred(languages, (language) => {
    const inLanguage = subtitles.filter((track) => !track.forced && track.language === language);
    return inLanguage.find((track) => !track.hearingImpaired) ?? inLanguage[0];
  });

const pickForcedSubtitle = <S extends SubtitleChoice>(subtitles: readonly S[], audioLanguage: PreferredLanguage | null): S | null =>
  audioLanguage === null ? null : (subtitles.find((track) => track.forced && track.language === audioLanguage) ?? null);

function wantsFullSubtitles({ showSubtitles, subtitleLanguages }: ViewerPreferences, audioLanguage: PreferredLanguage | null): boolean {
  switch (showSubtitles) {
    case 'always':
      return true;
    case 'never':
      return false;
    case 'whenAudioUnlisted':
      return audioLanguage === null || !subtitleLanguages.includes(audioLanguage);
  }
}

export function pickTracks<A extends AudioChoice, S extends SubtitleChoice>(tracks: FileTracks<A, S>, preferences: ViewerPreferences): PickedTracks<A, S> {
  const audio = pickAudio(tracks.audio, preferences.audioLanguages);
  const audioLanguage = knownLanguage(audio?.language);
  const full = wantsFullSubtitles(preferences, audioLanguage) ? pickFullSubtitle(tracks.subtitles, preferences.subtitleLanguages) : null;
  return { audio, subtitle: full ?? pickForcedSubtitle(tracks.subtitles, audioLanguage) };
}
