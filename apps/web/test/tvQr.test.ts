import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { encodeQr } from '../lib/tvQr';

const ALIGNMENTS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

const BLOCKS_M: Record<number, { ec: number; blocks: [number, number][] }> = {
  1: { ec: 10, blocks: [[1, 16]] },
  2: { ec: 16, blocks: [[1, 28]] },
  3: { ec: 26, blocks: [[1, 44]] },
  4: { ec: 18, blocks: [[2, 32]] },
  5: { ec: 24, blocks: [[2, 43]] },
  6: { ec: 16, blocks: [[4, 27]] },
  7: { ec: 18, blocks: [[4, 31]] },
  8: {
    ec: 22,
    blocks: [
      [2, 38],
      [2, 39],
    ],
  },
  9: {
    ec: 22,
    blocks: [
      [3, 36],
      [2, 37],
    ],
  },
  10: {
    ec: 26,
    blocks: [
      [4, 43],
      [1, 44],
    ],
  },
};

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsSyndromesZero(block: number[], ecCount: number): boolean {
  for (let i = 0; i < ecCount; i++) {
    const root = GF_EXP[i]!;
    let sum = 0;
    for (const coef of block) sum = gfMul(sum, root) ^ coef;
    if (sum !== 0) return false;
  }
  return true;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function decodeQrMatrix(modules: boolean[][]): string {
  const size = modules.length;
  const version = (size - 17) / 4;
  const spec = BLOCKS_M[version]!;

  let rawFormat = 0;
  for (let i = 0; i <= 5; i++) rawFormat = (rawFormat << 1) | (modules[8]![i] ? 1 : 0);
  rawFormat = (rawFormat << 1) | (modules[8]![7] ? 1 : 0);
  rawFormat = (rawFormat << 1) | (modules[8]![8] ? 1 : 0);
  rawFormat = (rawFormat << 1) | (modules[7]![8] ? 1 : 0);
  for (let i = 5; i >= 0; i--) rawFormat = (rawFormat << 1) | (modules[i]![8] ? 1 : 0);
  const unmaskedFormat = rawFormat ^ 0x5412;
  const eccLevel = (unmaskedFormat >>> 13) & 0b11;
  expect(eccLevel).toBe(0b00);
  const mask = (unmaskedFormat >>> 10) & 0b111;

  const reserved = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const markFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r >= 0 && r < size && c >= 0 && c < size) reserved[r]![c] = true;
      }
    }
  };
  markFinder(0, 0);
  markFinder(0, size - 7);
  markFinder(size - 7, 0);
  for (let i = 0; i < size; i++) {
    reserved[6]![i] = true;
    reserved[i]![6] = true;
  }
  for (const r of ALIGNMENTS[version]!) {
    for (const c of ALIGNMENTS[version]!) {
      if (reserved[r]![c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) reserved[r + dr]![c + dc] = true;
      }
    }
  }
  for (let i = 0; i < 9; i++) {
    reserved[8]![i] = true;
    reserved[i]![8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![size - 1 - i] = true;
    reserved[size - 1 - i]![8] = true;
  }
  reserved[size - 8]![8] = true;
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      reserved[a]![b] = true;
      reserved[b]![a] = true;
    }
  }

  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset++) {
        const col = right - colOffset;
        if (reserved[row]![col]) continue;
        const dark = modules[row]![col]!;
        bits.push((maskBit(mask, row, col) ? !dark : dark) ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const totalData = spec.blocks.reduce((sum, [count, words]) => sum + count * words, 0);
  const blockCount = spec.blocks.reduce((sum, [count]) => sum + count, 0);
  const totalCodewords = totalData + blockCount * spec.ec;
  const codewords: number[] = [];
  for (let i = 0; i < totalCodewords; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]!;
    codewords.push(byte);
  }

  const blockLengths: number[] = [];
  for (const [count, words] of spec.blocks) {
    for (let i = 0; i < count; i++) blockLengths.push(words);
  }
  const dataBlocks: number[][] = blockLengths.map(() => []);
  const ecBlocks: number[][] = blockLengths.map(() => []);
  const maxDataLen = Math.max(...blockLengths);
  let cursor = 0;
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < blockLengths.length; b++) {
      if (i < blockLengths[b]!) dataBlocks[b]!.push(codewords[cursor++]!);
    }
  }
  for (let i = 0; i < spec.ec; i++) {
    for (let b = 0; b < blockLengths.length; b++) {
      ecBlocks[b]!.push(codewords[cursor++]!);
    }
  }

  for (let b = 0; b < blockLengths.length; b++) {
    expect(rsSyndromesZero([...dataBlocks[b]!, ...ecBlocks[b]!], spec.ec)).toBe(true);
  }

  const stream = dataBlocks.flat();
  const dataBits: number[] = [];
  for (const byte of stream) {
    for (let i = 7; i >= 0; i--) dataBits.push((byte >>> i) & 1);
  }

  let pos = 0;
  const readBits = (width: number) => {
    let val = 0;
    for (let i = 0; i < width; i++) val = (val << 1) | dataBits[pos++]!;
    return val;
  };
  expect(readBits(4)).toBe(0b0100);
  const byteLen = readBits(version >= 10 ? 16 : 8);
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) bytes[i] = readBits(8);
  return new TextDecoder().decode(bytes);
}

describe('encodeQr', () => {
  test('round-trips arbitrary payloads across versions 1 to 10 with valid Reed-Solomon syndromes', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'grapheme-ascii', minLength: 1, maxLength: 210 }), (payload) => {
        const qr = encodeQr(payload);
        expect(qr.path.length).toBeGreaterThan(50);
        expect(decodeQrMatrix(qr.modules)).toBe(payload);
      }),
      {
        numRuns: 25,
        examples: [
          ['http://t/link'],
          ['http://tv.local/link?code=A1B2'],
          ['https://omnarr.home.example/link?code=KDRW-7HXP'],
          [`https://${'sub.'.repeat(25)}example.com/link?code=KDRW-7HXP`],
          [`https://${'sub.'.repeat(42)}example.com/link?code=KDRW-7HXP`],
        ],
      },
    );
  });

  test('produces different matrices for different codes', () => {
    const a = encodeQr('https://omnarr.home.example/link?code=KDRW-7HXP');
    const b = encodeQr('https://omnarr.home.example/link?code=MNPQ-2345');
    expect(a.path).not.toBe(b.path);
  });
});
