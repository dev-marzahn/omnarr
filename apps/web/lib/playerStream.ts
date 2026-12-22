import type { OfflineAudio, PlaySource } from '@omnarr/contracts';

import { remuxUrlAt } from './playerRemux';

export type PlayerAudio = OfflineAudio & ({ inPlainFile: true } | { remuxUrl: string } | { switchedInFile: true });

export type PlayerStream = {
  url: string;
  startsAt: number;
  opensAt: number;
  leadInEndsAt: number;
  seek: 'inPlace' | 'reload';
  hears: number | null;
};

export type StreamLinks = {
  streamUrl: (url: string) => string;
  remuxStart: (url: string, signal: AbortSignal) => Promise<number | undefined>;
  switchesAudioInPlace: boolean;
};

export type StreamRequest = { source: PlaySource; onPrimary: boolean; audio: readonly PlayerAudio[]; picked: number | null; at: number };
export type RoutedStream = { stream: PlayerStream; picked: number | null };

export const NOTHING_STREAMED: PlayerStream = { url: '', startsAt: 0, opensAt: 0, leadInEndsAt: 0, seek: 'inPlace', hears: null };

const wholeFile = (url: string, at: number, hears: number | null): PlayerStream => ({
  url,
  startsAt: 0,
  opensAt: at,
  leadInEndsAt: 0,
  seek: 'inPlace',
  hears,
});

export function plainTrack(audio: readonly PlayerAudio[]): number | null {
  const index = audio.findIndex((track) => track.inPlainFile);
  return index < 0 ? null : index;
}

export const fileDuration = (stream: PlayerStream, elementDuration: number): number | undefined =>
  stream.seek === 'inPlace' && Number.isFinite(elementDuration) ? elementDuration : undefined;

export async function streamFor({ source, onPrimary, audio, picked, at }: StreamRequest, links: StreamLinks, signal: AbortSignal): Promise<RoutedStream> {
  const plain = links.streamUrl(source.url);
  const track = onPrimary && picked !== null ? audio[picked] : undefined;
  if (!track) return { stream: wholeFile(plain, at, null), picked };
  if (links.switchesAudioInPlace || 'switchedInFile' in track) return { stream: wholeFile(plain, at, picked), picked };
  if (track.inPlainFile) return { stream: wholeFile(plain, at, null), picked };
  const url = remuxUrlAt(links.streamUrl(track.remuxUrl), at);
  const startsAt = await links.remuxStart(url, signal);
  if (startsAt === undefined) return { stream: wholeFile(plain, at, null), picked: plainTrack(audio) };
  return { stream: { url, startsAt, opensAt: 0, leadInEndsAt: at, seek: 'reload', hears: null }, picked };
}
