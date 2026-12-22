import { setImmediate as nextTurn } from 'node:timers/promises';

import { type Fingerprint, POINT_SECONDS } from './fingerprint.ts';
import { SHORTEST_MARKER_SECONDS } from './markerRules.ts';

export type Stretch = { from: number; to: number };
type SharedRun = Stretch & { shift: number };
type Pair = { first: string; second: string; run: SharedRun };

const points = (seconds: number) => Math.round(seconds / POINT_SECONDS);

const MOST_DIFFERING_BITS = 6;
const LONGEST_GAP = points(3.5);
const EDGE = points(2);
const SHORTEST = points(SHORTEST_MARKER_SECONDS);
const SHARE_OF_HIGHEST_COUNT = 0.25;
const COMPARED_EPISODES_AHEAD = 24;

const lengthOf = ({ from, to }: Stretch) => to - from;

function bitsSet(value: number): number {
  const pairs = value - ((value >>> 1) & 0x55555555);
  const nibbles = (pairs & 0x33333333) + ((pairs >>> 2) & 0x33333333);
  return Math.imul((nibbles + (nibbles >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

const samePoint = (a: number, b: number) => bitsSet(a ^ b) <= MOST_DIFFERING_BITS;

const soundChanges = (print: Fingerprint, at: number) => at === 0 || print[at] !== print[at - 1];

const sharesSound = (a: Fingerprint, at: number, b: Fingerprint, atInB: number) =>
  samePoint(a[at]!, b[atInB]!) && soundChanges(a, at) && soundChanges(b, atInB);

function runsAt(shift: number, a: Fingerprint, b: Fingerprint): Stretch[] {
  const runs: Stretch[] = [];
  let run: Stretch | undefined;
  const end = Math.min(a.length, b.length + shift);
  for (let at = Math.max(0, shift); at < end; at++) {
    if (!sharesSound(a, at, b, at - shift)) continue;
    if (run && at - run.to <= LONGEST_GAP) run.to = at;
    else runs.push((run = { from: at, to: at }));
  }
  return runs;
}

function withoutLooseEdges({ from, to }: Stretch, shift: number, a: Fingerprint, b: Fingerprint): Stretch {
  const matches = (at: number) => at >= from && at <= to && sharesSound(a, at, b, at - shift);
  const holds = (edge: number, inwards: 1 | -1) => {
    let matching = 0;
    for (let step = 0; step < EDGE; step++) if (matches(edge + step * inwards)) matching++;
    return matches(edge) && matching >= EDGE / 2;
  };
  let start = from;
  let end = to;
  while (start < end && !holds(start, 1)) start++;
  while (end > start && !holds(end, -1)) end--;
  return { from: start, to: end };
}

function longestSharedRun(a: Fingerprint, b: Fingerprint): SharedRun | undefined {
  let longest: SharedRun | undefined;
  for (let shift = SHORTEST - b.length; shift <= a.length - SHORTEST; shift++)
    for (const run of runsAt(shift, a, b)) {
      if (lengthOf(run) < SHORTEST || (longest && lengthOf(run) <= lengthOf(longest))) continue;
      const trimmed = withoutLooseEdges(run, shift, a, b);
      if (lengthOf(trimmed) >= SHORTEST && (!longest || lengthOf(trimmed) > lengthOf(longest))) longest = { ...trimmed, shift };
    }
  return longest;
}

const inSecond = ({ from, to, shift }: SharedRun): Stretch => ({ from: from - shift, to: to - shift });

function onlyMostSharedStretch(length: number, runs: readonly Stretch[]): Stretch | undefined {
  const counts = new Uint16Array(length);
  for (const { from, to } of runs) for (let at = from; at <= to; at++) counts[at]!++;
  const highest = counts.reduce((most, count) => Math.max(most, count), 0);
  if (highest === 0) return undefined;
  const enough = highest * SHARE_OF_HIGHEST_COUNT;
  let from = counts.indexOf(highest);
  let to = from;
  while (from > 0 && counts[from - 1]! >= enough) from--;
  while (to < length - 1 && counts[to + 1]! >= enough) to++;
  const anotherIsSharedAsMuch = counts.lastIndexOf(highest) > to;
  return anotherIsSharedAsMuch ? undefined : { from, to };
}

const coversHalf = (run: Stretch, stretch: Stretch) => Math.min(run.to, stretch.to) - Math.max(run.from, stretch.from) >= lengthOf(stretch) / 2;

type Comparing = { longestSeconds: number; signal: AbortSignal; onProgress: (fraction: number) => void };

async function sharedPairs(printsInEpisodeOrder: ReadonlyMap<string, Fingerprint>, { signal, onProgress }: Comparing): Promise<Pair[]> {
  const pairs: Pair[] = [];
  const episodes = [...printsInEpisodeOrder];
  for (const [index, [first, print]] of episodes.entries()) {
    onProgress(index / episodes.length);
    for (const [second, other] of episodes.slice(index + 1, index + 1 + COMPARED_EPISODES_AHEAD)) {
      await nextTurn();
      signal.throwIfAborted();
      const run = longestSharedRun(print, other);
      if (run) pairs.push({ first, second, run });
    }
  }
  return pairs;
}

export async function sharedStretches(printsInEpisodeOrder: ReadonlyMap<string, Fingerprint>, comparing: Comparing): Promise<Map<string, Stretch>> {
  const pairs = await sharedPairs(printsInEpisodeOrder, comparing);
  const candidates = new Map<string, Stretch>();
  for (const [episode, print] of printsInEpisodeOrder) {
    const runs = pairs.flatMap(({ first, second, run }) => (first === episode ? [run] : second === episode ? [inSecond(run)] : []));
    const stretch = onlyMostSharedStretch(print.length, runs);
    if (stretch) candidates.set(episode, stretch);
  }
  const agreed = new Set<string>();
  for (const { first, second, run } of pairs) {
    const [ofFirst, ofSecond] = [candidates.get(first), candidates.get(second)];
    if (ofFirst && ofSecond && coversHalf(run, ofFirst) && coversHalf(inSecond(run), ofSecond)) agreed.add(first).add(second);
  }
  const longest = points(comparing.longestSeconds);
  return new Map([...candidates].filter(([episode, stretch]) => agreed.has(episode) && lengthOf(stretch) >= SHORTEST && lengthOf(stretch) <= longest));
}
