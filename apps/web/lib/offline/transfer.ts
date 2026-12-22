import { isNoSpace, type WritableFile } from './files';
import { fileNameOf, type OfflineKey, type OfflineRecord, withCommitted } from './record';
import type { OfflineRecords } from './records';
import { type StallGuard, STALLED_AFTER_MS, stallGuard } from './timing';

export const RANGE_BYTES = 8 * 1024 * 1024;
const COMMIT_EVERY_MS = 1_000;

export type TransferJob = { key: OfflineKey; url: string };

export type CutShort =
  | { name: 'stopped' }
  | { name: 'removed' }
  | { name: 'resized'; totalBytes: number }
  | { name: 'noSpace'; reason: 'noSpaceToStart' | 'ranOutOfSpace' }
  | { name: 'noConnection' }
  | { name: 'expired' }
  | { name: 'missing' }
  | { name: 'failed' };

export type TransferOutcome = { name: 'stored' } | CutShort;

export type TransferStorage = {
  records: Pick<OfflineRecords, 'get' | 'update'>;
  open: (name: string) => Promise<WritableFile>;
};

const RAN_OUT = { name: 'noSpace', reason: 'ranOutOfSpace' } as const;

export const cutShortBy = (error: unknown): Extract<CutShort, { name: 'noSpace' | 'failed' }> => (isNoSpace(error) ? RAN_OUT : { name: 'failed' });

type ContentRange = { start: number | null; totalBytes: number };

function contentRangeOf(response: Response): ContentRange | undefined {
  const match = /^bytes (?:(\d+)-\d+|\*)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
  return match ? { start: match[1] === undefined ? null : Number(match[1]), totalBytes: Number(match[2]) } : undefined;
}

export function refusedBy(status: number): Extract<CutShort, { name: 'expired' | 'missing' | 'failed' }> {
  if (status === 403) return { name: 'expired' };
  if (status === 404) return { name: 'missing' };
  return { name: 'failed' };
}

type Slice = { from: number; to: number; totalBytes: number };
type OpenedBody = ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>;

function bodyOf(response: Response, { from, totalBytes }: Slice): { reader: OpenedBody } | CutShort {
  const range = contentRangeOf(response);
  const answersRange = response.status === 206 || response.status === 416;
  if (answersRange && range && range.totalBytes !== totalBytes) return { name: 'resized', totalBytes: range.totalBytes };
  if (response.status !== 206) return refusedBy(response.status);
  return range?.start === from && response.body ? { reader: response.body.getReader() } : { name: 'failed' };
}

function succeeds(write: () => boolean | void): boolean {
  try {
    return write() !== false;
  } catch {
    return false;
  }
}

class PartialFile {
  readonly #file: WritableFile;
  readonly #record: OfflineRecord;
  readonly #records: TransferStorage['records'];
  #writtenBytes: number;
  #committedBytes: number;
  #committedAtMs = Date.now();

  public constructor(file: WritableFile, record: OfflineRecord, records: TransferStorage['records']) {
    this.#file = file;
    this.#record = record;
    this.#records = records;
    this.#committedBytes = record.file.committedBytes;
    this.#writtenBytes = file.getSize() < this.#committedBytes ? 0 : this.#committedBytes;
  }

  public get writtenBytes(): number {
    return this.#writtenBytes;
  }

  public async prepare(): Promise<CutShort | undefined> {
    const cutShort = await this.commit();
    if (cutShort) return cutShort;
    const reserved = succeeds(() => {
      this.#file.truncate(this.#record.file.totalBytes);
      this.#file.truncate(this.#writtenBytes);
    });
    return reserved ? undefined : { name: 'noSpace', reason: this.#writtenBytes === 0 ? 'noSpaceToStart' : 'ranOutOfSpace' };
  }

  public async write(bytes: Uint8Array<ArrayBuffer>): Promise<CutShort | undefined> {
    if (!succeeds(() => this.#file.write(bytes, { at: this.#writtenBytes }) === bytes.length)) return RAN_OUT;
    this.#writtenBytes += bytes.length;
    return Date.now() - this.#committedAtMs >= COMMIT_EVERY_MS ? this.commit() : undefined;
  }

  public async commit(): Promise<CutShort | undefined> {
    if (this.#writtenBytes === this.#committedBytes) return undefined;
    if (!succeeds(() => this.#file.flush())) return RAN_OUT;
    const { fileId } = this.#record.file;
    const kept = await this.#records.update(this.#record, (current) => (current.file.fileId === fileId ? withCommitted(current, this.#writtenBytes) : current));
    if (kept?.file.fileId !== fileId) return { name: 'removed' };
    this.#committedBytes = this.#writtenBytes;
    this.#committedAtMs = Date.now();
    return undefined;
  }
}

async function writeBody(reader: OpenedBody, file: PartialFile, to: number, guard: StallGuard): Promise<CutShort | undefined> {
  while (true) {
    const piece = await reader.read().catch(() => undefined);
    if (!piece) return { name: 'noConnection' };
    if (piece.done) return file.writtenBytes === to ? undefined : { name: 'noConnection' };
    guard.moved();
    if (file.writtenBytes + piece.value.length > to) return { name: 'failed' };
    const cutShort = await file.write(piece.value);
    if (cutShort) return cutShort;
  }
}

async function fetchSlice(url: string, file: PartialFile, totalBytes: number, signal: AbortSignal): Promise<CutShort | undefined> {
  const from = file.writtenBytes;
  const slice = { from, to: Math.min(from + RANGE_BYTES, totalBytes), totalBytes };
  const guard = stallGuard(STALLED_AFTER_MS, signal);
  try {
    const headers = { Range: `bytes=${from}-${slice.to - 1}` };
    const response = await fetch(url, { headers, cache: 'no-store', signal: guard.signal }).catch(() => undefined);
    if (!response) return { name: 'noConnection' };
    const body = bodyOf(response, slice);
    if ('name' in body) return body;
    const cutShort = await writeBody(body.reader, file, slice.to, guard);
    if (cutShort) await body.reader.cancel().catch(() => undefined);
    return cutShort;
  } finally {
    guard.end();
  }
}

async function fill(file: PartialFile, totalBytes: number, url: string, signal: AbortSignal): Promise<TransferOutcome> {
  let cutShort = await file.prepare();
  while (!cutShort && file.writtenBytes < totalBytes) {
    const slice = await fetchSlice(url, file, totalBytes, signal);
    cutShort = (await file.commit()) ?? slice;
    if (signal.aborted) return { name: 'stopped' };
  }
  return cutShort ?? { name: 'stored' };
}

export async function transfer({ key, url }: TransferJob, { records, open }: TransferStorage, signal: AbortSignal): Promise<TransferOutcome> {
  let file: WritableFile | undefined;
  try {
    const record = await records.get(key);
    if (!record) return { name: 'removed' };
    file = await open(fileNameOf(record));
    return await fill(new PartialFile(file, record, records), record.file.totalBytes, url, signal);
  } catch (error) {
    return cutShortBy(error);
  } finally {
    file?.close();
  }
}
