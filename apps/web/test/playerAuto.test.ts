import type { PlaySourceFormat } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import {
  afterReading,
  afterStall,
  autoAt,
  autoQuality,
  autoStart,
  blendedKbps,
  bufferedEndAt,
  fetchedKbps,
  FULL_BUFFER_SECONDS,
  NO_STEP_UP_AFTER_STEP_DOWN_MS,
  STALL_WINDOW_MS,
  STEP_UP_AFTER_MS,
} from '../lib/playerAuto';
import { playableHeights } from '../lib/playerHeights';

const rung = (heightClass: number, bitRateKbps: number): PlaySourceFormat => ({
  container: 'mp4',
  heightClass,
  bitRateKbps,
  video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' },
});
const ALL = playableHeights(
  [
    { fileId: 'primary', url: '/primary', format: rung(2160, 40_000) },
    { fileId: '1080', url: '/1080', format: rung(1080, 6160) },
    { fileId: '720', url: '/720', format: rung(720, 3160) },
    { fileId: '480', url: '/480', format: rung(480, 1360) },
  ],
  () => true,
);
const RUNGS = ALL.slice(1);
const labelOf = (height: number) => ALL.find((candidate) => candidate.height === height)?.label;

describe('where Auto starts', () => {
  test('the highest height the measured bandwidth carries with headroom, else the lowest', () => {
    expect(autoStart(ALL, 60_000, undefined)?.label).toBe('4K');
    expect(autoStart(ALL, 10_000, undefined)?.label).toBe('1080p');
    expect(autoStart(ALL, 6_000, undefined)?.label).toBe('720p');
    expect(autoStart(ALL, 500, undefined)?.label).toBe('480p');
  });

  test('with nothing measured, where Auto last settled in this browser, else 720p or the highest below it', () => {
    expect(autoStart(RUNGS, undefined, 1080)?.label).toBe('1080p');
    expect(autoStart(RUNGS, undefined, 2160)?.label).toBe('720p');
    expect(
      autoStart(
        RUNGS.filter(({ height }) => height !== 720),
        undefined,
        undefined,
      )?.label,
    ).toBe('480p');
    expect(autoStart(ALL.slice(0, 1), undefined, undefined)?.label).toBe('4K');
  });

  test('a start guessed without a measurement moves up at once to the height the first measurement carries', () => {
    const guessed = autoAt(720, { guessed: true });
    expect(labelOf(afterReading(RUNGS, guessed, 50_000, 2_000).height)).toBe('1080p');
    expect(afterReading(RUNGS, guessed, 2_000, 2_000)).toEqual({ ...guessed, guessed: false });
    expect(afterReading(RUNGS, guessed, undefined, 2_000)).toEqual(guessed);
  });
});

describe('Auto steps', () => {
  test('repeated stalls step down one height; a single stall, or stalls far apart, do not', () => {
    const once = afterStall(RUNGS, autoAt(1080), 1_000);
    expect(once.height).toBe(1080);
    expect(afterStall(RUNGS, once, 1_000 + STALL_WINDOW_MS).height).toBe(1080);
    expect(afterStall(RUNGS, once, 5_000)).toEqual(autoAt(720, { noStepUpBefore: 5_000 + NO_STEP_UP_AFTER_STEP_DOWN_MS }));
    expect(afterStall(RUNGS, afterStall(RUNGS, autoAt(480), 0), 1).height).toBe(480);
  });

  test('steps up one height only once the connection has carried it for a while', () => {
    const carried = afterReading(RUNGS, autoAt(480), 20_000, 0);
    expect(carried).toEqual({ ...autoAt(480), carriedSince: 0 });
    expect(afterReading(RUNGS, carried, 20_000, STEP_UP_AFTER_MS - 1).height).toBe(480);
    expect(afterReading(RUNGS, carried, 20_000, STEP_UP_AFTER_MS).height).toBe(720);
    expect(afterReading(RUNGS, carried, 2_000, STEP_UP_AFTER_MS)).toEqual(autoAt(480));
  });

  test('after a step down, no step up for a while, however fast the measurement', () => {
    let state = afterStall(RUNGS, afterStall(RUNGS, autoAt(720), 0), 1);
    for (let now = 2; now < NO_STEP_UP_AFTER_STEP_DOWN_MS; now += 2_000) state = afterReading(RUNGS, state, 20_000, now);
    expect(state.height).toBe(480);
    const held = NO_STEP_UP_AFTER_STEP_DOWN_MS + 1;
    state = afterReading(RUNGS, state, 20_000, held);
    expect(afterReading(RUNGS, state, 20_000, held + STEP_UP_AFTER_MS).height).toBe(720);
  });
});

describe('the bandwidth measured from the stream', () => {
  const ranges = (...spans: [number, number][]): TimeRanges => ({
    length: spans.length,
    start: (index) => spans[index]![0],
    end: (index) => spans[index]![1],
  });

  test('reads how far the buffer reaches past the playing position', () => {
    expect(bufferedEndAt(ranges([0, 4], [10, 30]), 12)).toBe(30);
    expect(bufferedEndAt(ranges([0, 4]), 12)).toBe(12);
  });

  test('the seconds of media fetched per second, times the bitrate, while the browser is still fetching', () => {
    expect(fetchedKbps({ atMs: 0, bufferedEnd: 10, currentTime: 5 }, { atMs: 2_000, bufferedEnd: 14, currentTime: 7 }, 3000)).toBe(6000);
    expect(
      fetchedKbps({ atMs: 0, bufferedEnd: 5 + FULL_BUFFER_SECONDS, currentTime: 5 }, { atMs: 2_000, bufferedEnd: 27, currentTime: 7 }, 3000),
    ).toBeUndefined();
    expect(fetchedKbps({ atMs: 0, bufferedEnd: 10, currentTime: 5 }, { atMs: 2_000, bufferedEnd: 3, currentTime: 2 }, 3000)).toBeUndefined();
  });

  test('a seek between two readings is no download', () => {
    expect(fetchedKbps({ atMs: 0, bufferedEnd: 12, currentTime: 5 }, { atMs: 2_000, bufferedEnd: 305, currentTime: 305 }, 1360)).toBeUndefined();
    expect(fetchedKbps({ atMs: 0, bufferedEnd: 312, currentTime: 305 }, { atMs: 2_000, bufferedEnd: 14, currentTime: 10 }, 1360)).toBeUndefined();
  });

  test('blends each reading into the measurement, so one burst does not swing it', () => {
    expect(blendedKbps(undefined, 5000)).toBe(5000);
    expect(blendedKbps(5000, 15_000)).toBe(8000);
  });
});

describe('autoQuality', () => {
  const setup = (settled?: number) => {
    let now = 0;
    const kept: number[] = settled === undefined ? [] : [settled];
    const auto = autoQuality({ get: () => kept.at(-1), set: (height) => kept.push(height) > 0 }, () => now);
    return { auto, kept, tick: (ms: number) => (now += ms) };
  };

  test("a fast connection measured from the first load moves a device that can't decode the Primary to the 1080p Rung", () => {
    const { auto, kept, tick } = setup();
    const start = auto.pick(RUNGS);
    expect(start?.label).toBe('720p');
    auto.loaded(0);
    tick(2_000);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 60, currentTime: 1 })?.label).toBe('1080p');
    expect(kept).toEqual([720, 1080]);
  });

  test("the first measurement counts from the source's first frame, not its slow start", () => {
    const { auto, tick } = setup();
    const start = auto.pick(RUNGS);
    auto.loaded(0);
    tick(2_000);
    auto.firstFrame({ bufferedEnd: 2, currentTime: 0 });
    tick(2_000);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 8, currentTime: 0 })?.label).toBe('1080p');
  });

  test('a buffer already full at the first frame is measured from the load', () => {
    const { auto, tick } = setup();
    const start = auto.pick(RUNGS);
    auto.loaded(0);
    tick(1_000);
    auto.firstFrame({ bufferedEnd: 25, currentTime: 0 });
    tick(2_000);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 26, currentTime: 1 })?.label).toBe('1080p');
  });

  test('the measurement outlives a switch, so the next pick uses it', () => {
    const { auto, tick } = setup();
    const start = auto.pick(RUNGS);
    auto.loaded(0);
    tick(2_000);
    auto.onReading(RUNGS, start, { bufferedEnd: 60, currentTime: 1 });
    auto.release();
    expect(auto.pick(RUNGS)?.label).toBe('1080p');
  });

  test('a long seek forward on a slow connection does not step up', () => {
    const { auto, tick } = setup(480);
    const playing = auto.pick(RUNGS);
    auto.loaded(0);
    tick(2_000);
    auto.onReading(RUNGS, playing, { bufferedEnd: 3, currentTime: 1.5 });
    for (let reading = 0; reading < 15; reading++) {
      tick(2_000);
      const position = reading === 0 ? { bufferedEnd: 300, currentTime: 300 } : { bufferedEnd: 300 + reading * 2.5, currentTime: 300 + reading * 2 };
      expect(auto.onReading(RUNGS, playing, position)).toBeUndefined();
    }
  });

  test('a second stall steps down, and a height picked by hand is never stepped', () => {
    const { auto, tick } = setup(1080);
    auto.pick(RUNGS);
    tick(1);
    expect(auto.onStall(RUNGS)).toBeUndefined();
    tick(1);
    expect(auto.onStall(RUNGS)?.label).toBe('720p');
    auto.release();
    expect(auto.onStall(RUNGS)).toBeUndefined();
    expect(auto.onStall(RUNGS)).toBeUndefined();
  });
});
