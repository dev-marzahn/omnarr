import type { Markers, OfflineAudio, OfflineSource, PlayerUnitCard, PlaySourceFormat, PlaySubtitle, UnitWatch, ViewerPreferences } from '@omnarr/contracts';

export type UnitId = PlayerUnitCard['unitId'];
export type OfflineKey = { viewerId: string; unitId: UnitId };

export type OfflineTitle = Pick<PlayerUnitCard, 'unitId' | 'kind' | 'season' | 'episode' | 'title' | 'stillUrl' | 'work'>;

export type StopReason = 'noSpaceToStart' | 'ranOutOfSpace' | 'cantPlay' | 'gone' | 'notSetUp' | 'failed';

export type OfflineFile = {
  fileId: string;
  format: PlaySourceFormat;
  audio: OfflineAudio[];
  totalBytes: number;
  committedBytes: number;
};

export type OfflineCopy = { file: OfflineFile; durationSeconds: number | null; markers: Markers; preferences: ViewerPreferences };

type MayPredateMarkers = Omit<OfflineCopy, 'markers'> & Partial<Pick<OfflineCopy, 'markers'>>;

export type OfflineRecord = OfflineKey &
  MayPredateMarkers & {
    addedAt: number;
    title: OfflineTitle;
    extrasStored: boolean;
    startedOver: boolean;
    finishedAt?: number;
    stopped?: StopReason;
    watch?: UnitWatch;
  };

export type StoredSubtitle = Omit<PlaySubtitle, 'url'> & { webVtt: string };
export type OfflineExtras = { subtitles: StoredSubtitle[]; image?: Blob };

const EXTENSIONS: Record<PlaySourceFormat['container'], string> = {
  mp4: 'mp4',
  webm: 'webm',
  matroska: 'mkv',
  mpegts: 'ts',
  avi: 'avi',
  other: 'bin',
};

export const fileNameOf = ({ viewerId, unitId, file }: OfflineRecord): string => `${viewerId}.${unitId}.${file.fileId}.${EXTENSIONS[file.format.container]}`;

export const viewerOfFile = (name: string): string => name.slice(0, name.indexOf('.'));

export const pictureOf = ({ stillUrl, work }: OfflineTitle): string | undefined => stillUrl ?? work.backdropUrl ?? work.posterUrl;

export const isComplete = ({ file, extrasStored }: OfflineRecord): boolean => extrasStored && file.committedBytes === file.totalBytes;

export const isWaiting = (record: OfflineRecord): boolean => record.stopped === undefined && !isComplete(record);

export const startOverWith = (record: OfflineRecord, copy: OfflineCopy): OfflineRecord => ({
  ...record,
  ...copy,
  extrasStored: false,
  startedOver: record.startedOver || record.file.committedBytes > 0,
});

const finishedIfComplete = (record: OfflineRecord): OfflineRecord => (isComplete(record) ? { ...record, finishedAt: Date.now() } : record);

export const withCommitted = (record: OfflineRecord, committedBytes: number): OfflineRecord =>
  finishedIfComplete({ ...record, file: { ...record.file, committedBytes } });

export const withExtrasStored = (record: OfflineRecord): OfflineRecord => finishedIfComplete({ ...record, extrasStored: true });

export function withMarkersOfSameFile(record: OfflineRecord, { fileId, sizeBytes }: OfflineSource, markers: Markers): OfflineRecord {
  const { file } = record;
  return file.fileId === fileId && file.totalBytes === sizeBytes ? { ...record, markers } : record;
}
