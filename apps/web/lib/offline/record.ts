import type { OfflineAudio, PlayerUnitCard, PlaySourceFormat, PlaySubtitle, ViewerPreferences } from '@omnarr/contracts';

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

export type OfflineCopy = { file: OfflineFile; durationSeconds: number | null; preferences: ViewerPreferences };

export type OfflineRecord = OfflineKey &
  OfflineCopy & {
    addedAt: number;
    title: OfflineTitle;
    extrasStored: boolean;
    startedOver: boolean;
    stopped?: StopReason;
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

export const isComplete = ({ file, extrasStored }: OfflineRecord): boolean => extrasStored && file.committedBytes === file.totalBytes;

export const isWaiting = (record: OfflineRecord): boolean => record.stopped === undefined && !isComplete(record);

export const startOverWith = (record: OfflineRecord, copy: OfflineCopy): OfflineRecord => ({
  ...record,
  ...copy,
  extrasStored: false,
  startedOver: record.startedOver || record.file.committedBytes > 0,
});

export const withCommitted = (record: OfflineRecord, committedBytes: number): OfflineRecord => ({ ...record, file: { ...record.file, committedBytes } });
