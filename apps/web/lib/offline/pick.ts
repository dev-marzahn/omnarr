import type { LanguageCode, OfflineLinks, OfflineSource, PlaySourceFormat } from '@omnarr/contracts';

import { pickTracks } from '../tracks';
import type { OfflineCopy } from './record';

export const PREFERRED_HEIGHT = 720;

export type PlayableSource = OfflineSource & { format: PlaySourceFormat };
export type OfflineOffer = { heightClass: number; sizeBytes: number; otherAudio?: LanguageCode };

export function offlineSource(sources: readonly OfflineSource[], decodes: (format: PlaySourceFormat | null) => boolean): PlayableSource | undefined {
  const tallestFirst = sources
    .filter((source): source is PlayableSource => source.format !== null && decodes(source.format))
    .sort((a, b) => b.format.heightClass - a.format.heightClass);
  return tallestFirst.find(({ format }) => format.heightClass <= PREFERRED_HEIGHT) ?? tallestFirst.at(-1);
}

export const copyOf = ({ durationSeconds, markers, preferences }: OfflineLinks, { fileId, format, audio, sizeBytes }: PlayableSource): OfflineCopy => ({
  file: { fileId, format, audio, totalBytes: sizeBytes, committedBytes: 0 },
  durationSeconds,
  markers,
  preferences,
});

function otherAudioOf({ sources, preferences }: OfflineLinks, { audio }: PlayableSource, switchesAudioInPlace: boolean): LanguageCode | undefined {
  const streamed = pickTracks({ audio: sources[0]?.audio ?? [], subtitles: [] }, preferences).audio?.language;
  const heard = audio.find((track) => track.inPlainFile)?.language;
  const reachable = switchesAudioInPlace ? audio.map((track) => track.language) : [heard];
  return streamed === undefined || reachable.includes(streamed) ? undefined : heard;
}

export function offerOf(links: OfflineLinks, source: PlayableSource, switchesAudioInPlace: boolean): OfflineOffer {
  const otherAudio = otherAudioOf(links, source, switchesAudioInPlace);
  return { heightClass: source.format.heightClass, sizeBytes: source.sizeBytes, ...(otherAudio && { otherAudio }) };
}
