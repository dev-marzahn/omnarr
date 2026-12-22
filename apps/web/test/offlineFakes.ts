import { type Markers, noPreferences, type OfflineLinks, type OfflineLinksResult, type OfflineSource, type PlaySourceFormat } from '@omnarr/contracts';
import { ref } from 'vue';

import type { OfflineDevice, OfflineDownload, OfflineStatus } from '../lib/offline/downloads';
import type { OfflineFiles, WritableFile } from '../lib/offline/files';
import { type OfflineExtras, type OfflineKey, type OfflineRecord, type OfflineTitle, type UnitId, withExtrasStored } from '../lib/offline/record';
import type { OfflineRecords } from '../lib/offline/records';
import { transfer } from '../lib/offline/transfer';

export const MIB = 1024 * 1024;
const PIECE_BYTES = 3 * MIB;

export const unitId = (id: string) => id as UnitId;

export const title = (id: string): OfflineTitle => ({
  unitId: unitId(id),
  kind: 'episode',
  season: 1,
  episode: 2,
  title: 'The Long Night',
  stillUrl: `http://images/${id}`,
  work: { workId: 'show' as OfflineTitle['work']['workId'], kind: 'series', title: 'Harbour' },
});

export const downloadOf = (id: string, status: OfflineStatus, storedBytes: number, totalBytes = 1_100_000_000): OfflineDownload => ({
  title: title(id),
  durationSeconds: 2700,
  heightClass: 720,
  storedBytes,
  totalBytes,
  startedOver: false,
  finishedAt: 0,
  status,
});

export const h264 = (heightClass: number): PlaySourceFormat => ({
  container: 'mp4',
  heightClass,
  video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' },
});

export function videoBytes(size: number, seed: number): Uint8Array<ArrayBuffer> {
  const words = new Uint32Array(Math.ceil(size / 4));
  for (let index = 0; index < words.length; index++) words[index] = Math.imul(index + 1, seed) | 1;
  return new Uint8Array(words.buffer, 0, size);
}

export const sameBytes = (a: Uint8Array | undefined, b: Uint8Array): boolean => a !== undefined && Buffer.compare(a, b) === 0;

class PhoneOff extends Error {}

type StoredBytes = { live: Uint8Array<ArrayBuffer>; flushedTo: number };

export class Phone {
  public readonly videos = new Map<string, StoredBytes>();
  public readonly records = new Map<string, OfflineRecord>();
  public readonly extras = new Map<string, OfflineExtras>();
  public readonly openVideos = new Set<string>();
  public screenIsKeptOn = false;
  public quotaBytes = Infinity;
  public diskBytes = Infinity;
  public storesExtras = true;
  public diesAtStep = Infinity;
  public steps = 0;

  public step(): void {
    this.steps += 1;
    if (this.steps >= this.diesAtStep) throw new PhoneOff();
  }

  public get isOff(): boolean {
    return this.steps >= this.diesAtStep;
  }

  public restart(): void {
    this.diesAtStep = Infinity;
    this.openVideos.clear();
    for (const video of this.videos.values()) video.live.fill(0, video.flushedTo);
  }

  public video(name: string): Uint8Array | undefined {
    return this.videos.get(name)?.live;
  }
}

const quotaExceeded = () => new DOMException('full', 'QuotaExceededError');

function writableFile(phone: Phone, name: string): WritableFile {
  const video = phone.videos.get(name) ?? { live: new Uint8Array(0), flushedTo: 0 };
  phone.videos.set(name, video);
  phone.openVideos.add(name);
  return {
    getSize: () => video.live.length,
    truncate(size) {
      phone.step();
      if (size > phone.quotaBytes) throw quotaExceeded();
      const resized = new Uint8Array(size);
      resized.set(video.live.subarray(0, size));
      video.live = resized;
      video.flushedTo = Math.min(video.flushedTo, size);
    },
    write(source, options) {
      phone.step();
      const bytes = source as Uint8Array;
      const at = options?.at ?? 0;
      const end = at + bytes.length;
      if (end > phone.diskBytes) throw new DOMException('Failed to write to file', 'InvalidStateError');
      if (end > video.live.length) {
        const grown = new Uint8Array(end);
        grown.set(video.live);
        video.live = grown;
      }
      video.live.set(bytes, at);
      return bytes.length;
    },
    flush() {
      phone.step();
      video.flushedTo = video.live.length;
    },
    close: () => void phone.openVideos.delete(name),
  };
}

const phoneFiles = (phone: Phone): OfflineFiles => ({
  names: () => Promise.resolve([...phone.videos.keys()]),
  read: (name) => {
    const bytes = phone.videos.get(name)?.live;
    return Promise.resolve(bytes && new File([bytes], name));
  },
  remove: (name) => {
    if (phone.openVideos.has(name)) return Promise.reject(new DOMException('open', 'NoModificationAllowedError'));
    phone.videos.delete(name);
    return Promise.resolve();
  },
});

const idOf = ({ viewerId, unitId: unit }: OfflineKey) => `${viewerId}/${unit}`;

function phoneRecords(phone: Phone): OfflineRecords {
  const listeners = new Set<() => void>();
  const changing = <T>(work: () => T): Promise<T> => {
    try {
      phone.step();
      const result = work();
      for (const listener of listeners) listener();
      return Promise.resolve(result);
    } catch (error) {
      return Promise.reject(error as Error);
    }
  };
  return {
    all: () => Promise.resolve([...phone.records.values()]),
    get: (key) => Promise.resolve(phone.records.get(idOf(key))),
    add: (record) =>
      changing(() => {
        if (!phone.records.has(idOf(record))) phone.records.set(idOf(record), record);
      }),
    update: (key, change) =>
      changing(() => {
        const record = phone.records.get(idOf(key));
        if (!record) return undefined;
        const changed = change(record);
        phone.records.set(idOf(key), changed);
        return changed;
      }),
    remove: (key) =>
      changing(() => {
        phone.records.delete(idOf(key));
        phone.extras.delete(idOf(key));
      }),
    extrasOf: (key) => Promise.resolve(phone.extras.get(idOf(key))),
    keepExtras: (key, fileId, extras) =>
      changing(() => {
        const record = phone.records.get(idOf(key));
        if (record?.file.fileId !== fileId) return;
        if (!phone.storesExtras) throw quotaExceeded();
        phone.extras.set(idOf(key), extras);
        phone.records.set(idOf(key), withExtrasStored(record));
      }),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export class PrivateFolder {
  public readonly files = new Set<string>();
  readonly #open = new Set<string>();

  public getDirectoryHandle(): Promise<this> {
    return Promise.resolve(this);
  }

  public getFileHandle(name: string) {
    this.files.add(name);
    return Promise.resolve({ createSyncAccessHandle: () => this.#openAlone(name) });
  }

  public removeEntry(name: string): Promise<void> {
    if (this.#open.has(name)) return Promise.reject(new DOMException('open', 'NoModificationAllowedError'));
    this.files.delete(name);
    return Promise.resolve();
  }

  #openAlone(name: string) {
    if (this.#open.has(name)) return Promise.reject(new DOMException('open', 'NoModificationAllowedError'));
    this.#open.add(name);
    return Promise.resolve({ getSize: () => 0, close: () => void this.#open.delete(name) });
  }
}

function untilAborted(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_, reject) => {
    const abort = () => reject(new DOMException('aborted', 'AbortError'));
    signal?.addEventListener('abort', abort);
    if (signal?.aborted) abort();
  });
}

export type ServedVideo = { fileId: string; bytes: Uint8Array<ArrayBuffer>; listedBytes?: number; heightClass?: number };

export class Server {
  public videos: ServedVideo[] = [];
  public markers: Markers = {};
  public subtitles: string[] = [];
  public readonly requests: { url: string; range: string | undefined }[] = [];
  public linksAsked = 0;
  public linksRefused: Extract<OfflineLinksResult, { error: unknown }> | undefined;
  public videoStatus: number | undefined;
  public reachable = true;
  public streamAnswers = true;
  public cutsAfterBytes = Infinity;
  public stallsAfterBytes = Infinity;
  public subtitlesReadyAt = 0;
  readonly #unanswered: (() => void)[] = [];
  #linkAge = 0;

  public expireLinks(): void {
    this.#linkAge += 1;
  }

  public comesBack(): void {
    this.reachable = true;
    for (const answer of this.#unanswered.splice(0)) answer();
  }

  public readonly links = async (): Promise<OfflineLinksResult> => {
    this.linksAsked += 1;
    if (!this.reachable) await new Promise<void>((answer) => this.#unanswered.push(answer));
    if (this.linksRefused) return this.linksRefused;
    const sources = this.videos.map(({ fileId, bytes, listedBytes = bytes.length, heightClass = 720 }): OfflineSource => ({
      fileId,
      url: `http://stream/video/${fileId}/${this.#linkAge}`,
      format: h264(heightClass),
      sizeBytes: listedBytes,
      audio: [],
    }));
    const links: OfflineLinks = {
      sources,
      subtitles: this.subtitles.map((label) => ({
        url: `http://stream/subtitle/${label}/${this.#linkAge}`,
        label,
        default: false,
        forced: false,
        hearingImpaired: false,
      })),
      preferences: noPreferences(),
      durationSeconds: 2700,
      markers: this.markers,
    };
    return { links };
  };

  async #subtitle(label: string, signal: AbortSignal | null | undefined): Promise<Response> {
    const convertsForMs = this.subtitlesReadyAt - Date.now();
    if (convertsForMs > 0) await Promise.race([new Promise((ready) => setTimeout(ready, convertsForMs)), untilAborted(signal)]);
    return new Response(`WEBVTT ${label}`);
  }

  public readonly fetch = (url: string, init: RequestInit = {}): Promise<Response> => {
    const range = new Headers(init.headers).get('Range') ?? undefined;
    this.requests.push({ url, range });
    if (!this.reachable) return Promise.reject(new TypeError('Failed to fetch'));
    const [, , host, kind, id, age] = url.split('/');
    if (host === 'images') return Promise.resolve(new Response(`image of ${kind}`));
    if (!this.streamAnswers) return untilAborted(init.signal);
    if (Number(age) !== this.#linkAge) return Promise.resolve(new Response(null, { status: 403 }));
    if (kind === 'subtitle') return this.#subtitle(id!, init.signal);
    return Promise.resolve(this.#video(id!, range, init.signal ?? undefined));
  };

  #video(fileId: string, range: string | undefined, signal: AbortSignal | undefined): Response {
    const bytes = this.videos.find((video) => video.fileId === fileId)?.bytes;
    if (this.videoStatus !== undefined) return new Response(null, { status: this.videoStatus });
    if (!bytes) return new Response(null, { status: 404 });
    const asked = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
    if (!asked) return new Response(null, { status: 200 });
    const from = Number(asked[1]);
    if (from >= bytes.length) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${bytes.length}` } });
    const to = Math.min(Number(asked[2]) + 1, bytes.length);
    const headers = { 'Content-Range': `bytes ${from}-${to - 1}/${bytes.length}` };
    return new Response(this.#body(bytes, from, to, signal), { status: 206, headers });
  }

  #body(bytes: Uint8Array<ArrayBuffer>, from: number, to: number, signal: AbortSignal | undefined): ReadableStream<Uint8Array<ArrayBuffer>> {
    let at = from;
    return new ReadableStream({
      pull: (controller) => {
        if (signal?.aborted || at >= this.cutsAfterBytes) {
          controller.error(new TypeError('network error'));
          return;
        }
        if (at >= to) {
          controller.close();
          return;
        }
        if (at >= this.stallsAfterBytes) return untilAborted(signal);
        const end = Math.min(at + PIECE_BYTES, to, this.cutsAfterBytes, this.stallsAfterBytes);
        controller.enqueue(bytes.slice(at, end));
        at = end;
      },
    });
  }
}

export function deviceOf(phone: Phone, server: Server, support: OfflineDevice['support'] = ref('supported' as const)) {
  const records = phoneRecords(phone);
  const network = new EventTarget();
  let front: AbortController | undefined;
  const device: OfflineDevice = {
    records,
    files: phoneFiles(phone),
    server: { links: server.links, streamUrl: (url) => url, imageUrl: (url) => url },
    decodes: (format) => format?.video.codec === 'h264',
    transfer: async (job, signal) => {
      const outcome = await transfer(job, { records, open: (name) => Promise.resolve(writableFile(phone, name)) }, signal);
      return phone.isOff ? new Promise(() => undefined) : outcome;
    },
    network,
    keepScreenOn: () => {
      phone.screenIsKeptOn = true;
      return Promise.resolve(() => (phone.screenIsKeptOn = false));
    },
    switchesAudioInPlace: false,
    support,
    keepsFiles: { ask: () => Promise.resolve(true), answered: () => Promise.resolve(false) },
    whileInFront(task) {
      front = new AbortController();
      void task(front.signal);
      return () => front?.abort();
    },
  };
  return { device, comesOnline: () => network.dispatchEvent(new Event('online')) };
}
