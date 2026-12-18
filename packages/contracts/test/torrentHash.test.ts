import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { normalizeInfoHash } from '../src/torrentHash.ts';

const ALPHABET_BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALPHABET_HEX = '00443214c74254b635cf84653a56d7c675be77df';

const hexChar = fc.constantFrom(...'0123456789abcdefABCDEF'.split(''));
const hexString = (length: number) => fc.array(hexChar, { minLength: length, maxLength: length }).map((chars) => chars.join(''));

describe('normalizeInfoHash', () => {
  test('40 hex characters in any case become lowercase', async () => {
    await fc.assert(
      fc.property(hexString(40), (hex) => {
        expect(normalizeInfoHash(hex)).toBe(hex.toLowerCase());
      }),
      { numRuns: 40, seed: 1 },
    );
  });

  test('32 base32 characters become the same 40 hex characters', () => {
    expect(normalizeInfoHash(ALPHABET_BASE32)).toBe(ALPHABET_HEX);
    expect(normalizeInfoHash(ALPHABET_BASE32.toLowerCase())).toBe(ALPHABET_HEX);
    expect(normalizeInfoHash('A'.repeat(32))).toBe('0'.repeat(40));
    expect(normalizeInfoHash('7'.repeat(32))).toBe('f'.repeat(40));
  });

  test('a btmh SHA-256 multihash becomes its digest truncated to 40 hex characters', async () => {
    await fc.assert(
      fc.property(hexString(64), (digest) => {
        expect(normalizeInfoHash(`1220${digest}`)).toBe(digest.slice(0, 40).toLowerCase());
      }),
      { numRuns: 40, seed: 1 },
    );
  });

  test('anything else has no hash', async () => {
    for (const value of ['', 'xyz', 'c12fe1c06bba254a9dc9f519b335aa7c1367a8', `1221${'ab'.repeat(32)}`, '1'.repeat(32), `1220${'ab'.repeat(31)}`]) {
      expect(normalizeInfoHash(value), value).toBeUndefined();
    }
    await fc.assert(
      fc.property(fc.string({ maxLength: 31 }), (value) => {
        expect(normalizeInfoHash(value)).toBeUndefined();
      }),
      { numRuns: 40, seed: 1 },
    );
  });
});
