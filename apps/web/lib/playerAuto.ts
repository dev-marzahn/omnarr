import type { Height } from './playerHeights';

export const HEADROOM = 1.5;
export const FIRST_PLAY_HEIGHT = 720;
export const STALL_WINDOW_MS = 60_000;
export const STALLS_TO_STEP_DOWN = 2;
export const STEP_UP_AFTER_MS = 15_000;
export const NO_STEP_UP_AFTER_STEP_DOWN_MS = 60_000;
export const FULL_BUFFER_SECONDS = 20;
export const READ_EVERY_MS = 2_000;
const NEWEST_READING_WEIGHT = 0.3;
const PLAYED_BEYOND_ELAPSED_SECONDS = 1;

const carries = (height: Height, kbps: number): boolean => height.bitRateKbps !== undefined && height.bitRateKbps * HEADROOM <= kbps;

const highestCarried = (heights: readonly Height[], kbps: number): Height | undefined => heights.find((height) => carries(height, kbps));

const lowest = (heights: readonly Height[]): Height | undefined => heights[heights.length - 1];

export function autoStart(heights: readonly Height[], measuredKbps: number | undefined, settledHeight: number | undefined): Height | undefined {
  if (measuredKbps !== undefined) return highestCarried(heights, measuredKbps) ?? lowest(heights);
  return heights.find((height) => height.height === settledHeight) ?? heights.find((height) => height.height <= FIRST_PLAY_HEIGHT) ?? lowest(heights);
}

export type AutoState = { height: number; guessed: boolean; stalls: readonly number[]; carriedSince: number | null; noStepUpBefore: number };

export const autoAt = (height: number, { guessed = false, noStepUpBefore = 0 } = {}): AutoState => ({
  height,
  guessed,
  stalls: [],
  carriedSince: null,
  noStepUpBefore,
});

export function afterStall(heights: readonly Height[], state: AutoState, now: number): AutoState {
  const stalls = [...state.stalls.filter((at) => now - at < STALL_WINDOW_MS), now];
  const lower = heights.find((height) => height.height < state.height);
  if (lower && stalls.length >= STALLS_TO_STEP_DOWN) return autoAt(lower.height, { noStepUpBefore: now + NO_STEP_UP_AFTER_STEP_DOWN_MS });
  return { ...state, stalls, carriedSince: null };
}

function afterFirstMeasurement(heights: readonly Height[], state: AutoState, measuredKbps: number): AutoState {
  const carried = highestCarried(heights, measuredKbps);
  return carried && carried.height > state.height ? autoAt(carried.height) : { ...state, guessed: false };
}

export function afterReading(heights: readonly Height[], state: AutoState, measuredKbps: number | undefined, now: number): AutoState {
  if (state.guessed && measuredKbps !== undefined) return afterFirstMeasurement(heights, state, measuredKbps);
  const higher = heights.filter((height) => height.height > state.height).at(-1);
  if (now < state.noStepUpBefore || !higher || measuredKbps === undefined || !carries(higher, measuredKbps)) return { ...state, carriedSince: null };
  const carriedSince = state.carriedSince ?? now;
  if (now - carriedSince >= STEP_UP_AFTER_MS) return autoAt(higher.height);
  return { ...state, carriedSince };
}

export type BufferPosition = { bufferedEnd: number; currentTime: number };
export type BufferReading = BufferPosition & { atMs: number };

export function bufferedEndAt(ranges: TimeRanges, time: number): number {
  for (let index = 0; index < ranges.length; index++) if (ranges.start(index) <= time && time <= ranges.end(index)) return ranges.end(index);
  return time;
}

export function fetchedKbps(before: BufferReading, after: BufferReading, bitRateKbps: number): number | undefined {
  const elapsedSeconds = (after.atMs - before.atMs) / 1000;
  const fetchedSeconds = after.bufferedEnd - before.bufferedEnd;
  const playedSeconds = after.currentTime - before.currentTime;
  const browserWasIdle = before.bufferedEnd - before.currentTime >= FULL_BUFFER_SECONDS;
  const seeked = playedSeconds < 0 || playedSeconds > elapsedSeconds + PLAYED_BEYOND_ELAPSED_SECONDS;
  if (elapsedSeconds <= 0 || fetchedSeconds < 0 || browserWasIdle || seeked) return undefined;
  return (fetchedSeconds * bitRateKbps) / elapsedSeconds;
}

export const blendedKbps = (measured: number | undefined, reading: number): number =>
  measured === undefined ? reading : measured * (1 - NEWEST_READING_WEIGHT) + reading * NEWEST_READING_WEIGHT;

export type SettledHeight = { get: () => number | undefined; set: (height: number) => boolean };

export function autoQuality(settledHeight: SettledHeight, now: () => number = Date.now) {
  let state: AutoState | undefined;
  let measuredKbps: number | undefined;
  let baseline: BufferReading | undefined;

  function moveTo(heights: readonly Height[], next: AutoState): Height | undefined {
    const moved = next.height !== state?.height;
    state = next;
    if (!moved) return undefined;
    settledHeight.set(next.height);
    return heights.find((height) => height.height === next.height);
  }

  return {
    pick(heights: readonly Height[]): Height | undefined {
      const held = state && heights.find((height) => height.height === state?.height);
      if (held) return held;
      const start = autoStart(heights, measuredKbps, settledHeight.get());
      if (start) moveTo(heights, autoAt(start.height, { guessed: measuredKbps === undefined }));
      return start;
    },
    follow(playing: Height) {
      state = autoAt(playing.height);
    },
    release() {
      state = undefined;
    },
    loaded(at: number) {
      baseline = { atMs: now(), bufferedEnd: at, currentTime: at };
    },
    firstFrame(position: BufferPosition) {
      if (position.bufferedEnd - position.currentTime < FULL_BUFFER_SECONDS) baseline = { atMs: now(), ...position };
    },
    onReading(heights: readonly Height[], playing: Height | undefined, position: BufferPosition): Height | undefined {
      const reading = { atMs: now(), ...position };
      const kbps = baseline && playing?.bitRateKbps !== undefined ? fetchedKbps(baseline, reading, playing.bitRateKbps) : undefined;
      baseline = reading;
      if (kbps !== undefined) measuredKbps = blendedKbps(measuredKbps, kbps);
      return state && moveTo(heights, afterReading(heights, state, measuredKbps, reading.atMs));
    },
    onStall(heights: readonly Height[]): Height | undefined {
      if (!state) return undefined;
      const next = afterStall(heights, state, now());
      if (next.height !== state.height) measuredKbps = undefined;
      return moveTo(heights, next);
    },
  };
}

export type AutoQuality = ReturnType<typeof autoQuality>;
