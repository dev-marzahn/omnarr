import type { OfflineLinks, PlayDto, PlaySource, UnitWatch } from '@omnarr/contracts';
import { type Ref, ref, shallowRef } from 'vue';

import { reached } from '../reached';
import type { Running } from './connection';
import { isNoSpace } from './files';
import { linksAsker, type LinksRefusal } from './links';
import { copyOf, offerOf, type OfflineOffer, offlineSource, type PlayableSource } from './pick';
import { downloadQueue, type QueueDevice } from './queue';
import {
  fileNameOf,
  isComplete,
  type OfflineExtras,
  type OfflineFile,
  type OfflineKey,
  type OfflineRecord,
  type OfflineTitle,
  pictureOf,
  type StopReason,
  type UnitId,
} from './record';
import type { OfflineSupport } from './support';

export type OfflineStatus =
  | { name: 'waiting' }
  | { name: 'downloading' }
  | { name: 'noConnection' }
  | { name: 'finished' }
  | { name: 'cleared' }
  | { name: 'stopped'; reason: StopReason };

export type OfflineDownload = {
  title: OfflineTitle;
  imageUrl?: string;
  durationSeconds: number | null;
  heightClass: number;
  storedBytes: number;
  totalBytes: number;
  startedOver: boolean;
  finishedAt: number;
  status: OfflineStatus;
  watch?: UnitWatch;
};

export type OfflineRefusal = Exclude<OfflineSupport, 'supported'> | LinksRefusal | 'noConnection' | 'noSpace';
export type UndoStart = () => Promise<void>;
export type StartResult = { undo: UndoStart } | { refused: OfflineRefusal };
export type OfferResult = { offer: OfflineOffer } | { refused: OfflineRefusal };

export type OfflinePlayback = Pick<PlayDto, 'subtitles' | 'preferences' | 'durationSeconds' | 'markers'> & {
  source: PlaySource;
  audio: OfflineFile['audio'];
  release: () => void;
};

export type OfflineUsage = { ownBytes: number; othersBytes: number };

export type OfflineDevice = QueueDevice & {
  switchesAudioInPlace: boolean;
  support: Readonly<Ref<OfflineSupport | undefined>>;
  keepsFiles: { ask: () => Promise<boolean>; answered: () => Promise<boolean> };
  whileInFront: (task: (signal: AbortSignal) => Promise<void>) => () => void;
};

export type OfflineDownloads = {
  downloads: Readonly<Ref<readonly OfflineDownload[]>>;
  isRead: Readonly<Ref<boolean>>;
  usage: Readonly<Ref<OfflineUsage>>;
  keepsFiles: Readonly<Ref<boolean>>;
  offer: (unitId: UnitId) => Promise<OfferResult>;
  start: (title: OfflineTitle) => Promise<StartResult>;
  retry: (unitId: UnitId) => Promise<void>;
  remove: (unitId: UnitId) => Promise<void>;
  open: (unitId: UnitId) => Promise<OfflinePlayback | undefined>;
  stop: () => void;
};

type Offered = { source: PlayableSource; links: OfflineLinks };

const titleOf = ({ unitId, kind, season, episode, title, stillUrl, work }: OfflineTitle): OfflineTitle => ({
  unitId,
  kind,
  season,
  episode,
  title,
  stillUrl,
  work,
});

const storedBytesOf = (records: readonly OfflineRecord[]): number => records.reduce((sum, { file }) => sum + file.committedBytes, 0);

function usageOf(records: readonly OfflineRecord[], viewerId: string): OfflineUsage {
  return {
    ownBytes: storedBytesOf(records.filter((record) => record.viewerId === viewerId)),
    othersBytes: storedBytesOf(records.filter((record) => record.viewerId !== viewerId)),
  };
}

export function offlineDownloads(viewerId: string, device: OfflineDevice): OfflineDownloads {
  const { records, files } = device;
  const downloads = shallowRef<readonly OfflineDownload[]>([]);
  const isRead = ref(false);
  const usage = shallowRef<OfflineUsage>({ ownBytes: 0, othersBytes: 0 });
  const keepsFiles = ref(false);
  const imageUrls = new Map<UnitId, string>();
  const clearedFiles = new Set<string>();
  const closing = new AbortController();
  const askLinks = linksAsker(device.server.links);
  let running: Running | undefined;
  let latestRead = 0;

  const keyOf = (unitId: UnitId): OfflineKey => ({ viewerId, unitId });
  const isCleared = (record: OfflineRecord): boolean => isComplete(record) && clearedFiles.has(fileNameOf(record));

  function statusOf(record: OfflineRecord): OfflineStatus {
    if (isCleared(record)) return { name: 'cleared' };
    if (isComplete(record)) return { name: 'finished' };
    if (record.stopped) return { name: 'stopped', reason: record.stopped };
    if (running?.unitId !== record.unitId) return { name: 'waiting' };
    return { name: running.connected ? 'downloading' : 'noConnection' };
  }

  function forgetImage(unitId: UnitId): void {
    const url = imageUrls.get(unitId);
    if (url !== undefined) URL.revokeObjectURL(url);
    imageUrls.delete(unitId);
  }

  async function loadImages(own: readonly OfflineRecord[]): Promise<void> {
    const missing = own.filter((record) => record.extrasStored && !imageUrls.has(record.unitId));
    for (const { unitId } of missing) {
      const image = (await records.extrasOf(keyOf(unitId)))?.image;
      if (image && !imageUrls.has(unitId) && !closing.signal.aborted) imageUrls.set(unitId, URL.createObjectURL(image));
    }
  }

  const downloadOf = (record: OfflineRecord): OfflineDownload => ({
    title: record.title,
    imageUrl: imageUrls.get(record.unitId) ?? pictureOf(record.title),
    durationSeconds: record.durationSeconds,
    heightClass: record.file.format.heightClass,
    storedBytes: record.file.committedBytes,
    totalBytes: record.file.totalBytes,
    startedOver: record.startedOver,
    finishedAt: record.finishedAt ?? record.addedAt,
    status: statusOf(record),
    watch: record.watch,
  });

  async function refresh(): Promise<void> {
    const read = ++latestRead;
    const all = await records.all();
    const own = all.filter((record) => record.viewerId === viewerId).sort((a, b) => a.addedAt - b.addedAt);
    await loadImages(own);
    if (read !== latestRead || closing.signal.aborted) return;
    const kept = new Set(own.map(({ unitId }) => unitId));
    for (const unitId of imageUrls.keys()) if (!kept.has(unitId)) forgetImage(unitId);
    downloads.value = own.map(downloadOf);
    usage.value = usageOf(
      all.filter((record) => !isCleared(record)),
      viewerId,
    );
    isRead.value = true;
  }

  const refreshed = () => void refresh().catch(() => undefined);

  async function storedFile(record: OfflineRecord): Promise<File | undefined> {
    const name = fileNameOf(record);
    const file = await files.read(name);
    const whole = file?.size === record.file.totalBytes ? file : undefined;
    if (whole) clearedFiles.delete(name);
    else clearedFiles.add(name);
    return whole;
  }

  async function checkFinished(): Promise<void> {
    await Promise.all((await records.all()).filter(isComplete).map(storedFile));
    await refresh();
  }

  const knownSupport = () => reached(device.support, (support) => support !== undefined, closing.signal);

  async function offered(unitId: UnitId): Promise<Offered | { refused: OfflineRefusal }> {
    const support = await knownSupport();
    if (support !== 'supported') return { refused: support };
    const answer = await askLinks(unitId, closing.signal);
    if ('name' in answer) return { refused: answer.name === 'refused' ? answer.reason : answer.name };
    const source = offlineSource(answer.links.sources, device.decodes);
    return source ? { source, links: answer.links } : { refused: 'cantPlay' };
  }

  async function remove(unitId: UnitId): Promise<void> {
    const record = await records.get(keyOf(unitId));
    if (!record) return;
    await records.remove(record);
    clearedFiles.delete(fileNameOf(record));
    await files.remove(fileNameOf(record)).catch(() => undefined);
  }

  async function restoreCleared(cleared: OfflineRecord): Promise<void> {
    clearedFiles.add(fileNameOf(cleared));
    await records.update(cleared, ({ watch }) => ({ ...cleared, watch }));
  }

  async function addOrReplace(cleared: OfflineRecord | undefined, record: OfflineRecord): Promise<UndoStart> {
    const kept = await records.update(record, (current) => (isCleared(current) ? { ...record, watch: current.watch } : current));
    if (!kept) await records.add(record);
    clearedFiles.delete(fileNameOf(record));
    return cleared && kept?.addedAt === record.addedAt ? () => restoreCleared(cleared) : () => remove(record.unitId);
  }

  async function retry(unitId: UnitId): Promise<void> {
    await records.update(keyOf(unitId), ({ stopped: _stopped, ...record }) => record);
  }

  async function begin(): Promise<() => void> {
    await reached(device.support, (support) => support === 'supported', closing.signal);
    keepsFiles.value = await device.keepsFiles.answered();
    const stopListening = records.onChange(refreshed);
    const runQueue = downloadQueue(viewerId, device, askLinks, (now) => {
      running = now;
      refreshed();
    });
    refreshed();
    const stopQueue = device.whileInFront(async (signal) => {
      await checkFinished().catch(() => undefined);
      await runQueue(signal);
    });
    return () => {
      stopQueue();
      stopListening();
    };
  }

  const begun = begin();

  return {
    downloads,
    isRead,
    usage,
    keepsFiles,
    async offer(unitId) {
      const answer = await offered(unitId);
      return 'refused' in answer ? answer : { offer: offerOf(answer.links, answer.source, device.switchesAudioInPlace) };
    },
    async start(title) {
      const existing = (await knownSupport()) === 'supported' ? await records.get(keyOf(title.unitId)) : undefined;
      if (existing && !isCleared(existing)) {
        await retry(title.unitId);
        return { undo: () => remove(title.unitId) };
      }
      const answer = await offered(title.unitId);
      if ('refused' in answer) return answer;
      keepsFiles.value = await device.keepsFiles.ask();
      const copy = copyOf(answer.links, answer.source);
      try {
        const undo = await addOrReplace(existing, {
          ...keyOf(title.unitId),
          ...copy,
          addedAt: Date.now(),
          title: titleOf(title),
          extrasStored: false,
          startedOver: false,
        });
        return { undo };
      } catch (error) {
        if (isNoSpace(error)) return { refused: 'noSpace' };
        throw error;
      }
    },
    retry,
    remove,
    async open(unitId) {
      const record = await records.get(keyOf(unitId));
      if (!record || !isComplete(record)) return undefined;
      const [video, extras] = await Promise.all([storedFile(record), records.extrasOf(record)]);
      if (!video || !extras) {
        refreshed();
        return undefined;
      }
      return playbackOf(record, video, extras);
    },
    stop() {
      closing.abort();
      void begun.then(
        (end) => end(),
        () => undefined,
      );
      for (const unitId of imageUrls.keys()) forgetImage(unitId);
      downloads.value = [];
    },
  };
}

function playbackOf({ file, durationSeconds, markers = {}, preferences }: OfflineRecord, video: File, extras: OfflineExtras): OfflinePlayback {
  const urls: string[] = [];
  const urlOf = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return url;
  };
  return {
    source: { fileId: file.fileId, url: urlOf(video), format: file.format },
    subtitles: extras.subtitles.map(({ webVtt, ...track }) => ({ ...track, url: urlOf(new Blob([webVtt], { type: 'text/vtt' })) })),
    audio: file.audio,
    durationSeconds,
    markers,
    preferences,
    release() {
      for (const url of urls) URL.revokeObjectURL(url);
    },
  };
}
