import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export type LibraryFile = { kind: 'found'; path: string; size: number; mtimeMs: number } | { kind: 'outside' } | { kind: 'missing' };

const OUTSIDE: LibraryFile = { kind: 'outside' };
const MISSING: LibraryFile = { kind: 'missing' };

function isBelow(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

const orMissing = <T>(promise: Promise<T>): Promise<T | undefined> => promise.catch(() => undefined);

export async function libraryFile(path: string, libraryRoot: string): Promise<LibraryFile> {
  if (!isAbsolute(path) || !isBelow(resolve(path), resolve(libraryRoot))) return OUTSIDE;
  const [real, realRoot] = await Promise.all([orMissing(realpath(path)), orMissing(realpath(libraryRoot))]);
  if (!real || !realRoot) return MISSING;
  if (!isBelow(real, realRoot)) return OUTSIDE;
  const info = await orMissing(stat(real));
  return info?.isFile() ? { kind: 'found', path: real, size: info.size, mtimeMs: info.mtimeMs } : MISSING;
}
