// Browser helpers that work on a plain-http LAN page (no public URL is the default), where
// `crypto.randomUUID` and `navigator.clipboard` don't exist because the page isn't a secure context.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { copyText, newId } from '../lib/browser';

const root = fileURLToPath(new URL('..', import.meta.url));
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'test' || entry.name.startsWith('.')) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : /\.(vue|ts)$/.test(entry.name) ? [path] : [];
  });

test('no app source uses an API that a plain-http page lacks, except lib/browser.ts', () => {
  const files = sources(root).filter((file) => !file.endsWith(join('lib', 'browser.ts')));
  expect(files.length).toBeGreaterThan(20);
  const offenders = files.filter((file) => /crypto\.randomUUID|navigator\.clipboard|crypto\.subtle/.test(readFileSync(file, 'utf8')));
  expect(offenders.map((file) => file.slice(root.length))).toEqual([]);
});

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('newId', () => {
  const cryptoFrom = (bytes: Uint8Array): Crypto =>
    ({
      getRandomValues: <T extends ArrayBufferView>(target: T): T => {
        new Uint8Array(target.buffer, target.byteOffset, target.byteLength).set(bytes);
        return target;
      },
    }) as Crypto;

  test('makes distinct v4 UUIDs preserving input bytes without crypto.randomUUID', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ minLength: 16, maxLength: 16 }), (bytes) => {
        const id = newId(cryptoFrom(bytes));
        expect(id).toMatch(UUID_V4);
        const hex = id.replaceAll('-', '');
        for (let i = 0; i < 16; i++) {
          const out = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
          const mask = i === 6 ? 0x0f : i === 8 ? 0x3f : 0xff;
          expect(out & mask).toBe(bytes[i]! & mask);
        }
        const altered = bytes.slice();
        altered[0] = altered[0]! ^ 1;
        expect(newId(cryptoFrom(altered))).not.toBe(id);
      }),
    );
  });
});

describe('copyText', () => {
  test('uses the Clipboard API when the page has it', async () => {
    const copied: string[] = [];
    const fallbackCopied: string[] = [];
    const clipboard = { writeText: async (text: string) => void copied.push(text) } as unknown as Clipboard;
    await copyText('abc', { clipboard, fallback: (text) => fallbackCopied.push(text) > 0 });
    expect(copied).toEqual(['abc']);
    expect(fallbackCopied).toEqual([]);
  });

  test('falls back on a plain-http page, where there is no Clipboard API', async () => {
    const fallbackCopied: string[] = [];
    await copyText('abc', { clipboard: undefined, fallback: (text) => fallbackCopied.push(text) > 0 });
    expect(fallbackCopied).toEqual(['abc']);
  });

  test('fails when neither way copies', async () => {
    await expect(copyText('abc', { clipboard: undefined, fallback: () => false })).rejects.toThrow();
  });
});
