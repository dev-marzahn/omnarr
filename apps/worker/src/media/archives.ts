// The `lsar -j` fields read (unar 1.10.8, Debian trixie): `lsarContents[]` with
// `XADFileName`, `XADFileSize`, `XADIsDirectory` and `XADIsEncrypted`;
// `lsarProperties.XADIsEncrypted`; and `lsarError`, non-zero for a damaged
// set. A set with encrypted headers makes lsar exit 2 with "This archive
// requires a password to unpack" instead of a listing.
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { DEFAULT_LIMITS } from '@omnarr/contracts';

import { type ChildOutput, childOutput } from '../runtime/child.ts';
import { JobFailure } from '../runtime/lease.ts';

export type RarListing = {
  entries: { name: string; sizeBytes: number }[];
  /** What extraction writes: the sum of the files' sizes, for the free-space check. */
  unpackedBytes: number;
  encrypted: boolean;
};

type LsarJson = {
  lsarError?: number;
  lsarContents?: { XADFileName?: string; XADFileSize?: number; XADIsDirectory?: number; XADIsEncrypted?: number }[];
  lsarProperties?: { XADIsEncrypted?: number };
};

const PART = /^(.*)\.part(\d+)\.rar$/i;
const RAR = /\.rar$/i;
const NEEDS_PASSWORD = /requires a password/i;

/**
 * The first volume of every RAR set under `dir`, sorted: `name.rar` (with or
 * without `.r00`…), or the lowest `name.partNN.rar` of a part set (part 1
 * when it is there). Symlinks are not followed.
 */
export async function findRarSets(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string) => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const parts = new Map<string, { path: string; part: number }>();
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      if (!entry.isFile() || !RAR.test(entry.name)) continue;
      const part = PART.exec(entry.name);
      if (!part) {
        found.push(path);
        continue;
      }
      const key = part[1]!.toLowerCase();
      const number = Number(part[2]);
      const lowest = parts.get(key);
      if (!lowest || number < lowest.part) parts.set(key, { path, part: number });
    }
    for (const { path } of parts.values()) found.push(path);
  };
  await walk(dir);
  return found.sort();
}

const needsPassword = ({ stdout, stderr }: ChildOutput) => NEEDS_PASSWORD.test(`${stdout.toString()}${stderr}`);

/** Lists a set with `lsar -j`. A damaged or incomplete set is `unpackFailed`; one with encrypted headers lists as encrypted and empty. */
export async function listSet(firstVolume: string, signal: AbortSignal): Promise<RarListing> {
  const unreadable = () => new JobFailure('unpackFailed', `lsar can't read ${firstVolume}: the set is damaged or incomplete.`);
  const output = await childOutput('lsar', ['-j', firstVolume], { signal, timeoutMs: DEFAULT_LIMITS.unarTimeoutMs });
  if (output.exitCode !== 0) {
    if (needsPassword(output)) return { entries: [], unpackedBytes: 0, encrypted: true };
    throw unreadable();
  }
  let listing: LsarJson;
  try {
    listing = JSON.parse(output.stdout.toString()) as LsarJson;
  } catch {
    throw unreadable();
  }
  if (listing.lsarError) throw unreadable();
  const files = (listing.lsarContents ?? []).filter((entry) => entry.XADIsDirectory !== 1);
  const entries = files.map((entry) => ({ name: entry.XADFileName ?? '', sizeBytes: entry.XADFileSize ?? 0 }));
  return {
    entries,
    unpackedBytes: entries.reduce((sum, entry) => sum + entry.sizeBytes, 0),
    encrypted: listing.lsarProperties?.XADIsEncrypted === 1 || files.some((entry) => entry.XADIsEncrypted === 1),
  };
}

/**
 * Extracts a set with `unar -o <outDir> -D -f -q <first volume>` (never in
 * place: `outDir` is under staging). An encrypted set is `passwordProtected`,
 * any other non-zero exit or the `unarTimeoutMs` timeout `unpackFailed`, a
 * missing `unar` `pipelineError`; an abort rejects with the signal's reason.
 */
export async function extractSet(firstVolume: string, outDir: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw signal.reason;
  await mkdir(outDir, { recursive: true });
  const output = await childOutput('unar', ['-o', outDir, '-D', '-f', '-q', firstVolume], { signal, timeoutMs: DEFAULT_LIMITS.unarTimeoutMs });
  if (output.exitCode === 0) return;
  if (needsPassword(output)) throw new JobFailure('passwordProtected', `unar can't extract ${firstVolume}: it needs a password.`);
  if (output.timedOut)
    throw new JobFailure('unpackFailed', `unar didn't finish extracting ${firstVolume} within ${DEFAULT_LIMITS.unarTimeoutMs / 60_000} min.`);
  throw new JobFailure('unpackFailed', `unar can't extract ${firstVolume}: the set is damaged or incomplete (exit code ${String(output.exitCode)}).`);
}
