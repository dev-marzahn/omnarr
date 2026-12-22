import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { MarkersJobFile } from '@omnarr/contracts';

import { type Fingerprint, fingerprintFrom } from './fingerprint.ts';
import type { MarkerKind } from './markerRules.ts';

type FileIdentity = Pick<MarkersJobFile, 'fileId' | 'inode'>;

const KEPT_UNUSED_MS = 90 * 24 * 60 * 60 * 1000;

export class FingerprintCache {
  public constructor(private readonly folder: string) {}

  private pathOf({ fileId, inode }: FileIdentity, kind: MarkerKind): string {
    const identity = createHash('sha256')
      .update(JSON.stringify([fileId, inode]))
      .digest('hex');
    return join(this.folder, `${identity}.${kind}`);
  }

  public async read(file: FileIdentity, kind: MarkerKind): Promise<Fingerprint | undefined> {
    const path = this.pathOf(file, kind);
    const bytes = await readFile(path).catch(() => undefined);
    const whole = bytes !== undefined && bytes.length > 0 && bytes.length % Uint32Array.BYTES_PER_ELEMENT === 0;
    if (!whole) return undefined;
    const now = new Date();
    await utimes(path, now, now);
    return fingerprintFrom(bytes);
  }

  public async write(file: FileIdentity, kind: MarkerKind, print: Fingerprint): Promise<void> {
    if (print.length === 0) return;
    const path = this.pathOf(file, kind);
    const partial = `${path}.partial`;
    await mkdir(this.folder, { recursive: true });
    try {
      await writeFile(partial, print);
      await rename(partial, path);
    } finally {
      await rm(partial, { force: true });
    }
  }

  public async deleteUnused(): Promise<void> {
    const entries = await readdir(this.folder, { withFileTypes: true }).catch(() => []);
    const unusedSince = Date.now() - KEPT_UNUSED_MS;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const path = join(this.folder, entry.name);
      if ((await stat(path)).mtimeMs < unusedSince) await rm(path, { force: true });
    }
  }
}
