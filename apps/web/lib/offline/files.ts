import { newId } from '../browser';

export type WritableFile = Pick<FileSystemSyncAccessHandle, 'getSize' | 'truncate' | 'write' | 'flush' | 'close'>;

export interface OfflineFiles {
  names(): Promise<string[]>;
  read(name: string): Promise<File | undefined>;
  remove(name: string): Promise<void>;
}

const DIRECTORY = 'offline';

const directory = async (): Promise<FileSystemDirectoryHandle> => (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true });

const isNotFound = (error: unknown): boolean => error instanceof DOMException && error.name === 'NotFoundError';

async function unlessNotFound<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

export const isNoSpace = (error: unknown): boolean => error instanceof DOMException && error.name === 'QuotaExceededError';

export async function openForWriting(name: string): Promise<WritableFile> {
  const file = await (await directory()).getFileHandle(name, { create: true });
  return file.createSyncAccessHandle();
}

export const browserFiles: OfflineFiles = {
  async names() {
    const names: string[] = [];
    for await (const name of (await directory()).keys()) names.push(name);
    return names;
  },
  read: (name) => unlessNotFound(async () => (await (await directory()).getFileHandle(name)).getFile()),
  remove: (name) => unlessNotFound(async () => (await directory()).removeEntry(name)),
};

const hasFileApis = (): boolean =>
  'getDirectory' in navigator.storage && typeof FileSystemFileHandle !== 'undefined' && 'createSyncAccessHandle' in FileSystemFileHandle.prototype;

export async function storesVideos(): Promise<boolean> {
  if (!hasFileApis()) return false;
  const name = `probe.${newId()}`;
  try {
    const file = await openForWriting(name);
    const size: unknown = file.getSize();
    file.close();
    return typeof size === 'number';
  } catch (error) {
    if (isNoSpace(error)) return true;
    throw error;
  } finally {
    await browserFiles.remove(name).catch(() => undefined);
  }
}
