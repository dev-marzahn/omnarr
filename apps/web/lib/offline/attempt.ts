import type { OfflineLinks, OfflineLinksResult, OfflineSource, PlaySourceFormat } from '@omnarr/contracts';

import { fetchExtras, type TitleUrls } from './extras';
import type { AskLinks, LinksRefusal } from './links';
import { copyOf, offlineSource } from './pick';
import { type OfflineCopy, type OfflineRecord, pictureOf, type UnitId, withMarkersOfSameFile } from './record';
import type { OfflineRecords } from './records';
import { runWithin } from './timing';
import { cutShortBy, type TransferJob, type TransferOutcome } from './transfer';

export type OfflineServer = {
  links: (unitId: UnitId) => Promise<OfflineLinksResult | undefined>;
  streamUrl: (url: string) => string;
  imageUrl: (url: string) => string;
};

export type AttemptDevice = {
  records: OfflineRecords;
  server: OfflineServer;
  decodes: (format: PlaySourceFormat | null) => boolean;
  transfer: (job: TransferJob, signal: AbortSignal) => Promise<TransferOutcome>;
};

export type AttemptOutcome =
  | Exclude<TransferOutcome, { name: 'resized' }>
  | { name: 'replaced'; copy: OfflineCopy }
  | { name: 'refused'; reason: LinksRefusal };

export type Attempt = (record: OfflineRecord, onAnswer: () => void, signal: AbortSignal) => Promise<AttemptOutcome>;

export function attemptWith({ records, server, decodes, transfer }: AttemptDevice, askLinks: AskLinks): Attempt {
  function urlsOf({ title }: OfflineRecord, source: OfflineSource, { subtitles }: OfflineLinks): TitleUrls {
    const picture = pictureOf(title);
    return {
      video: server.streamUrl(source.url),
      subtitles: subtitles.map((subtitle) => ({ ...subtitle, url: server.streamUrl(subtitle.url) })),
      picture: picture === undefined ? undefined : server.imageUrl(picture),
    };
  }

  async function storeExtras(record: OfflineRecord, urls: TitleUrls, onAnswer: () => void, signal: AbortSignal): Promise<TransferOutcome> {
    if (record.extrasStored) return { name: 'stored' };
    try {
      const fetched = await fetchExtras(urls, onAnswer, signal);
      if ('name' in fetched) return fetched;
      await records.keepExtras(record, record.file.fileId, fetched.extras);
      return { name: 'stored' };
    } catch (error) {
      return cutShortBy(error);
    }
  }

  async function storeAll(record: OfflineRecord, urls: TitleUrls, onAnswer: () => void, signal: AbortSignal): Promise<TransferOutcome> {
    const run = runWithin(signal);
    const extras = storeExtras(record, urls, onAnswer, run.signal).then((outcome) => {
      if (outcome.name === 'noSpace') run.abort();
      return outcome;
    });
    try {
      const video = await transfer({ key: { viewerId: record.viewerId, unitId: record.unitId }, url: urls.video }, run.signal);
      if (video.name !== 'stored') run.abort();
      const besideIt = await extras;
      return video.name === 'stored' || besideIt.name === 'noSpace' ? besideIt : video;
    } finally {
      run.abort();
      await extras;
      run.end();
    }
  }

  async function attempted(record: OfflineRecord, onAnswer: () => void, signal: AbortSignal): Promise<AttemptOutcome> {
    const answer = await askLinks(record.unitId, signal);
    if ('name' in answer) return answer;
    const { links } = answer;
    const source = links.sources.find(({ fileId }) => fileId === record.file.fileId);
    if (!source) {
      const replacement = offlineSource(links.sources, decodes);
      return replacement ? { name: 'replaced', copy: copyOf(links, replacement) } : { name: 'refused', reason: 'cantPlay' };
    }
    await records.update(record, (current) => withMarkersOfSameFile(current, source, links.markers));
    const outcome = await storeAll(record, urlsOf(record, source, links), onAnswer, signal);
    if (outcome.name !== 'resized') return outcome;
    const { file, durationSeconds, preferences } = record;
    return { name: 'replaced', copy: { file: { ...file, totalBytes: outcome.totalBytes, committedBytes: 0 }, durationSeconds, markers: {}, preferences } };
  }

  return (record, onAnswer, signal) => attempted(record, onAnswer, signal).catch(cutShortBy);
}
