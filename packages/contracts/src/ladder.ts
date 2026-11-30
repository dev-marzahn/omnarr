import { z } from 'zod';

import { type ProbeSummary, TargetVideoCodec, type TargetFormat, type VideoStream } from './playback.ts';

export const RUNG_HEIGHTS = [1080, 720, 480] as const;
export const RungHeight = z.union([z.literal(1080), z.literal(720), z.literal(480)]);
export type RungHeight = z.infer<typeof RungHeight>;

export const RUNG_VIDEO_KBPS: Record<RungHeight, number> = { 1080: 6000, 720: 3000, 480: 1200 };
export const RUNG_AUDIO_KBPS = 160;

export function rungTarget(height: RungHeight): TargetFormat {
  return {
    containers: ['mp4'],
    video: { codecs: ['h264'], maxHeight: height, maxBitrateKbps: RUNG_VIDEO_KBPS[height], hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 8 } },
    audio: { codecs: ['aac'], maxChannels: 2 },
    subtitles: { mode: 'text', textFormats: ['srt'] },
  };
}

export function rungSizeBytes(height: RungHeight, durationMs: number): number {
  const bitsPerMs = RUNG_VIDEO_KBPS[height] + RUNG_AUDIO_KBPS;
  return Math.round((bitsPerMs * durationMs) / 8);
}

const HEIGHT_CLASSES = [
  { height: 2160, minWidth: 3200, minHeight: 1800 },
  { height: 1440, minWidth: 2240, minHeight: 1260 },
  { height: 1080, minWidth: 1600, minHeight: 900 },
  { height: 720, minWidth: 1120, minHeight: 630 },
  { height: 480, minWidth: 720, minHeight: 432 },
] as const;

export function heightClass({ width, height }: Pick<VideoStream, 'width' | 'height'>): number {
  return HEIGHT_CLASSES.find((frame) => width >= frame.minWidth || height >= frame.minHeight)?.height ?? height;
}

export const heightLabel = (height: number): string => (height === 2160 ? '4K' : `${height}p`);

function decodesAsRung(video: VideoStream, height: RungHeight): boolean {
  const { codecs, hdr, maxBitDepth } = rungTarget(height).video;
  const codec = TargetVideoCodec.safeParse(video.codec);
  return codec.success && codecs.includes(codec.data) && video.bitDepth <= maxBitDepth[codec.data] && (hdr !== 'sdrOnly' || video.hdr === 'sdr');
}

export function rungsToMake(primary: ProbeSummary, rungs: readonly RungHeight[]): RungHeight[] {
  const video = primary.streams.find((stream) => stream.kind === 'video');
  if (!video) return [];
  const primaryClass = heightClass(video);
  const isRungAlready = (height: RungHeight) => height === primaryClass && decodesAsRung(video, height);
  return RUNG_HEIGHTS.filter((height) => rungs.includes(height) && height <= primaryClass && !isRungAlready(height));
}
