export type QrMatrix = {
  size: number;
  modules: boolean[][];
  path: string;
};

type VersionSpec = {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  blocks: [number, number][];
  alignments: number[];
};

const VERSIONS: VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, blocks: [[1, 16]], alignments: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, blocks: [[1, 28]], alignments: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, blocks: [[1, 44]], alignments: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, blocks: [[2, 32]], alignments: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, blocks: [[2, 43]], alignments: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, blocks: [[4, 27]], alignments: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, blocks: [[4, 31]], alignments: [6, 22, 38] },
  {
    version: 8,
    totalCodewords: 242,
    ecPerBlock: 22,
    blocks: [
      [2, 38],
      [2, 39],
    ],
    alignments: [6, 24, 42],
  },
  {
    version: 9,
    totalCodewords: 292,
    ecPerBlock: 22,
    blocks: [
      [3, 36],
      [2, 37],
    ],
    alignments: [6, 26, 46],
  },
  {
    version: 10,
    totalCodewords: 346,
    ecPerBlock: 26,
    blocks: [
      [4, 43],
      [1, 44],
    ],
    alignments: [6, 28, 50],
  },
];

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
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = Array.from({ length: poly.length + 1 }, () => 0);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: number[], ecCount: number): number[] {
  const gen = rsGenerator(ecCount);
  const rem = Array.from({ length: ecCount }, () => 0);
  for (const byte of data) {
    const factor = byte ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < ecCount; i++) {
      rem[i] = rem[i]! ^ gfMul(gen[i + 1]!, factor);
    }
  }
  return rem;
}

function dataCapacity(spec: VersionSpec): number {
  return spec.blocks.reduce((sum, [count, words]) => sum + count * words, 0);
}

function pickVersion(byteLength: number): VersionSpec {
  for (const spec of VERSIONS) {
    const countBits = spec.version >= 10 ? 16 : 8;
    const totalBits = 4 + countBits + byteLength * 8;
    if (Math.ceil(totalBits / 8) <= dataCapacity(spec)) return spec;
  }
  throw new Error('QR payload exceeds supported length');
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const capacity = dataCapacity(spec);
  const bits: number[] = [];
  const pushBits = (value: number, width: number) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8);
  for (const byte of bytes) pushBits(byte, 8);

  const maxBits = capacity * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]!;
    codewords.push(byte);
  }

  let padToggle = 0;
  while (codewords.length < capacity) {
    codewords.push(padToggle === 0 ? 0xec : 0x11);
    padToggle ^= 1;
  }
  return codewords;
}

function interleaveCodewords(data: number[], spec: VersionSpec): number[] {
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (const [count, words] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.slice(offset, offset + words);
      offset += words;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }

  const out: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((block) => block.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) out.push(block[i]!);
  }
  return out;
}

function formatBitsForMask(mask: number): number {
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionInfoBits(version: number): number {
  let rem = version << 12;
  for (let i = 5; i >= 0; i--) {
    if (rem & (1 << (i + 12))) rem ^= 0x1f25 << i;
  }
  return (version << 12) | rem;
}

function maskMatches(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function buildBaseMatrix(spec: VersionSpec): { size: number; modules: boolean[][]; fixed: boolean[][] } {
  const size = spec.version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const fixed = Array.from({ length: size }, () => Array.from({ length: size }, () => false));

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r]![c] = dark;
    fixed[r]![c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFixed(top + dr, left + dc, inside && (border || core));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  for (const r of spec.alignments) {
    for (const c of spec.alignments) {
      if (fixed[r]![c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFixed(r + dr, c + dc, dark);
        }
      }
    }
  }

  for (let i = 0; i < 9; i++) {
    if (i === 6) continue;
    setFixed(8, i, false);
    setFixed(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFixed(8, size - 1 - i, false);
    setFixed(size - 1 - i, 8, false);
  }
  setFixed(size - 8, 8, true);

  if (spec.version >= 7) {
    const bits = versionInfoBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFixed(a, b, dark);
      setFixed(b, a, dark);
    }
  }

  return { size, modules, fixed };
}

function writeFormatInfo(modules: boolean[][], size: number, mask: number): void {
  const bits = formatBitsForMask(mask);
  const bit = (index: number) => ((bits >>> index) & 1) === 1;

  for (let i = 0; i <= 5; i++) modules[8]![i] = bit(14 - i);
  modules[8]![7] = bit(8);
  modules[8]![8] = bit(7);
  modules[7]![8] = bit(6);
  for (let i = 0; i <= 5; i++) modules[5 - i]![8] = bit(5 - i);

  for (let i = 0; i <= 6; i++) modules[size - 1 - i]![8] = bit(14 - i);
  for (let i = 0; i <= 7; i++) modules[8]![size - 8 + i] = bit(7 - i);
}

function applyDataAndMask(base: { size: number; modules: boolean[][]; fixed: boolean[][] }, codewords: number[], mask: number): boolean[][] {
  const { size, fixed } = base;
  const grid = base.modules.map((row) => [...row]);
  let bitIndex = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset++) {
        const col = right - colOffset;
        if (fixed[row]![col]) continue;
        const byteIdx = bitIndex >>> 3;
        const bitPos = 7 - (bitIndex & 7);
        const bit = byteIdx < codewords.length ? ((codewords[byteIdx]! >>> bitPos) & 1) === 1 : false;
        grid[row]![col] = maskMatches(mask, row, col) ? !bit : bit;
        bitIndex++;
      }
    }
    upward = !upward;
  }

  writeFormatInfo(grid, size, mask);
  return grid;
}

function penaltyScore(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0;
  let darkCount = 0;

  for (let r = 0; r < size; r++) {
    let rowRun = 1;
    let colRun = 1;
    for (let c = 0; c < size; c++) {
      if (grid[r]![c]) darkCount++;
      if (c > 0) {
        if (grid[r]![c] === grid[r]![c - 1]) {
          rowRun++;
        } else {
          if (rowRun >= 5) score += rowRun - 2;
          rowRun = 1;
        }
        if (grid[c]![r] === grid[c - 1]![r]) {
          colRun++;
        } else {
          if (colRun >= 5) score += colRun - 2;
          colRun = 1;
        }
      }
    }
    if (rowRun >= 5) score += rowRun - 2;
    if (colRun >= 5) score += colRun - 2;
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r]![c];
      if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) {
        score += 3;
      }
    }
  }

  const ratio = Math.abs((darkCount * 100) / (size * size) - 50);
  score += Math.floor(ratio / 5) * 10;
  return score;
}

function modulesToPath(modules: boolean[][]): string {
  const parts: string[] = [];
  for (let r = 0; r < modules.length; r++) {
    const row = modules[r]!;
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < row.length && row[c]) c++;
      parts.push(`M${start} ${r}h${c - start}v1h-${c - start}z`);
    }
  }
  return parts.join('');
}

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = pickVersion(bytes.length);
  const data = encodeDataCodewords(bytes, spec);
  const codewords = interleaveCodewords(data, spec);
  const base = buildBaseMatrix(spec);

  let bestModules: boolean[][] | undefined;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyDataAndMask(base, codewords, mask);
    const candidateScore = penaltyScore(candidate);
    if (candidateScore < bestScore) {
      bestScore = candidateScore;
      bestModules = candidate;
    }
  }

  const modules = bestModules!;
  return {
    size: base.size,
    modules,
    path: modulesToPath(modules),
  };
}
