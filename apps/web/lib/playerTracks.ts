import { languageName, type OfflineAudio, type PlayDto, type PlaySubtitle, type PreferredLanguage, type ViewerPreferences } from '@omnarr/contracts';

import { pickTracks } from './tracks';

export type TrackPicks = { audio: number | null; subtitle: number | null };
export type TrackLabel = { name: string; details: string[] };

const CHANNEL_NAMES: Readonly<Record<number, string>> = { 1: 'Mono', 2: 'Stereo', 6: '5.1', 8: '7.1' };

const channelName = (channels: number): string => CHANNEL_NAMES[channels] ?? `${channels} channels`;

const nameOf = (language: OfflineAudio['language']): string => (language ? languageName(language) : 'Unknown');

export const audioLabel = ({ language, channels, title }: OfflineAudio): TrackLabel => ({
  name: nameOf(language),
  details: [channelName(channels), ...(title ? [title] : [])],
});

export function subtitleLabel({ language, forced, hearingImpaired }: PlaySubtitle): TrackLabel {
  const kind = forced ? ' (Forced)' : hearingImpaired ? ' (SDH)' : '';
  return { name: `${nameOf(language)}${kind}`, details: [] };
}

export type HeldLanguages = { audio?: PreferredLanguage; subtitle?: PreferredLanguage | 'off' };

type PlayTracks = Pick<PlayDto, 'subtitles' | 'preferences'> & { audio: OfflineAudio[] };

const indexOf = <T>(tracks: readonly T[], picked: T | null): number | null => (picked === null ? null : tracks.indexOf(picked));

export const heldLanguage = (language: OfflineAudio['language']): PreferredLanguage | undefined =>
  language === undefined || language === 'multi' ? undefined : language;

const inTracks = (language: PreferredLanguage | 'off' | undefined, tracks: readonly { language?: OfflineAudio['language'] }[]): PreferredLanguage | undefined =>
  language !== undefined && language !== 'off' && tracks.some((track) => track.language === language) ? language : undefined;

const firstOf = (language: PreferredLanguage | undefined, languages: readonly PreferredLanguage[]): PreferredLanguage[] =>
  language === undefined ? [...languages] : [language, ...languages.filter((other) => other !== language)];

function heldPreferences({ audio, subtitles, preferences }: PlayTracks, held: HeldLanguages): ViewerPreferences {
  const subtitle = inTracks(
    held.subtitle,
    subtitles.filter((track) => !track.forced),
  );
  return {
    audioLanguages: firstOf(inTracks(held.audio, audio), preferences.audioLanguages),
    subtitleLanguages: firstOf(subtitle, preferences.subtitleLanguages),
    showSubtitles: subtitle === undefined ? preferences.showSubtitles : 'always',
  };
}

export function startingPicks(play: PlayTracks, held: HeldLanguages = {}): TrackPicks {
  const picked = pickTracks(play, heldPreferences(play, held));
  return { audio: indexOf(play.audio, picked.audio), subtitle: held.subtitle === 'off' ? null : indexOf(play.subtitles, picked.subtitle) };
}
