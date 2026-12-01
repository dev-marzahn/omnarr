import type { PlayableSources, PlaySourceFormat } from '@omnarr/contracts';

export type DecodeSupport = { typeSupported: (mime: string) => boolean; hdrDisplay: boolean };

type LevelTable = readonly (readonly [maxHeightClass: number, level: string])[];

const levelFor = (table: LevelTable, heightClass: number): string =>
  (table.find(([maxHeightClass]) => heightClass <= maxHeightClass) ?? table[table.length - 1]!)[1];

const AVC_PROFILES: Record<string, string> = {
  baseline: '4200',
  'constrained baseline': '42E0',
  main: '4D40',
  high: '6400',
  'high 10': '6E00',
  'high 4:2:2': '7A00',
};
const AVC_LEVELS: LevelTable = [
  [480, '1E'],
  [720, '1F'],
  [1080, '28'],
  [1440, '32'],
  [Infinity, '33'],
];
const HEVC_LEVELS: LevelTable = [
  [720, '93'],
  [1080, '120'],
  [1440, '150'],
  [Infinity, '153'],
];
const AV1_LEVELS: LevelTable = [
  [480, '04'],
  [720, '05'],
  [1080, '08'],
  [1440, '12'],
  [Infinity, '13'],
];
const VP9_LEVELS: LevelTable = [
  [480, '30'],
  [720, '31'],
  [1080, '40'],
  [1440, '50'],
  [Infinity, '51'],
];

function videoCodecOf({ heightClass, video: { codec, profile, bitDepth } }: PlaySourceFormat): string | undefined {
  const deep = bitDepth > 8;
  switch (codec) {
    case 'h264':
      return `avc1.${AVC_PROFILES[profile?.toLowerCase() ?? ''] ?? (deep ? '6E00' : '6400')}${levelFor(AVC_LEVELS, heightClass)}`;
    case 'hevc':
      return `${deep ? 'hvc1.2.4' : 'hvc1.1.6'}.L${levelFor(HEVC_LEVELS, heightClass)}.B0`;
    case 'av1':
      return `av01.0.${levelFor(AV1_LEVELS, heightClass)}M.${deep ? '10' : '08'}`;
    case 'vp9':
      return `vp09.${deep ? '02' : '00'}.${levelFor(VP9_LEVELS, heightClass)}.${deep ? '10' : '08'}`;
    default:
      return undefined;
  }
}

const AUDIO_CODECS: Record<string, string> = {
  aac: 'mp4a.40.2',
  mp3: 'mp4a.40.34',
  ac3: 'ac-3',
  eac3: 'ec-3',
  opus: 'opus',
  flac: 'flac',
  vorbis: 'vorbis',
  dts: 'dtsc',
  truehd: 'mlpa',
};

const MATROSKA_ASKED_BY_ITS_CODECS_IN_MP4 = ['video/x-matroska', 'video/mp4'];

const CONTAINER_TYPES: Partial<Record<PlaySourceFormat['container'], readonly string[]>> = {
  mp4: ['video/mp4'],
  webm: ['video/webm'],
  matroska: MATROSKA_ASKED_BY_ITS_CODECS_IN_MP4,
  mpegts: ['video/mp2t'],
};

export function mediaTypesOf(format: PlaySourceFormat): string[] {
  const containers = CONTAINER_TYPES[format.container];
  const video = videoCodecOf(format);
  const audio = format.audio && AUDIO_CODECS[format.audio.codec];
  if (!containers || !video || (format.audio && !audio)) return [];
  const codecs = [video, audio].filter(Boolean).join(',');
  return containers.map((container) => `${container}; codecs="${codecs}"`);
}

export function decodes(format: PlaySourceFormat | null, support: DecodeSupport): boolean {
  if (!format || (format.video.hdr !== 'sdr' && !support.hdrDisplay)) return false;
  return mediaTypesOf(format).some(support.typeSupported);
}

export const preparingHere = ({ formats, rungDue }: PlayableSources, decodable: (format: PlaySourceFormat | null) => boolean): boolean =>
  rungDue && !formats.some(decodable);
