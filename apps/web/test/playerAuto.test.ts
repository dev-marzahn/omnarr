import type { PlaySourceFormat } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { autoQuality, bufferedEndAt, FULL_BUFFER_SECONDS, NO_STEP_UP_AFTER_STEP_DOWN_MS, STALL_WINDOW_MS, STEP_UP_AFTER_MS } from '../lib/playerAuto';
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

const setup = (settled?: number) => {
  let now = 0;
  const kept: number[] = settled === undefined ? [] : [settled];
  const auto = autoQuality({ get: () => kept.at(-1), set: (height) => kept.push(height) > 0 }, () => now);
  return { auto, kept, tick: (ms: number) => (now += ms) };
};

describe('where Auto starts', () => {
  test('with nothing measured, starts where Auto last settled in this browser, else 720p or the highest below it', () => {
    expect(setup(1080).auto.pick(RUNGS)?.label).toBe('1080p');
    expect(setup(2160).auto.pick(RUNGS)?.label).toBe('720p');
    expect(setup().auto.pick(RUNGS.filter(({ height }) => height !== 720))?.label).toBe('480p');
    expect(setup().auto.pick(ALL.slice(0, 1))?.label).toBe('4K');
  });

  test('once bandwidth is measured, picks the highest height it carries with headroom, else the lowest', () => {
    const pickAfterMeasured = (fetchedSecondsIn2s: number) => {
      const { auto, tick } = setup(480);
      const playing = auto.pick(ALL);
      auto.loaded(0);
      tick(2_000);
      auto.onReading(ALL, playing, { bufferedEnd: fetchedSecondsIn2s, currentTime: 0 });
      auto.release();
      return auto.pick(ALL)?.label;
    };
    expect(pickAfterMeasured(100)).toBe('4K');
    expect(pickAfterMeasured(15)).toBe('1080p');
    expect(pickAfterMeasured(9)).toBe('720p');
    expect(pickAfterMeasured(0.5)).toBe('480p');
  });

  test('a guessed start moves up at once on a fast first reading, or holds on a slow or missing reading', () => {
    const fast = setup();
    const fastStart = fast.auto.pick(RUNGS);
    fast.auto.loaded(0);
    fast.tick(2_000);
    expect(fast.auto.onReading(RUNGS, fastStart, { bufferedEnd: 60, currentTime: 1 })?.label).toBe('1080p');
    expect(fast.kept).toEqual([720, 1080]);

    const slow = setup();
    const slowStart = slow.auto.pick(RUNGS);
    slow.auto.loaded(0);
    slow.tick(2_000);
    expect(slow.auto.onReading(RUNGS, slowStart, { bufferedEnd: 1, currentTime: 1 })).toBeUndefined();
    slow.tick(2_000);
    expect(slow.auto.onReading(RUNGS, slowStart, { bufferedEnd: 60, currentTime: 2 })).toBeUndefined();

    const none = setup();
    const noneStart = none.auto.pick(RUNGS);
    expect(none.auto.onReading(RUNGS, noneStart, { bufferedEnd: 60, currentTime: 1 })).toBeUndefined();
  });
});

describe('Auto steps', () => {
  test('repeated stalls step down one height; a single stall, spaced stalls, or the lowest height do not', () => {
    const { auto, tick } = setup(1080);
    auto.pick(RUNGS);
    tick(1_000);
    expect(auto.onStall(RUNGS)).toBeUndefined();
    tick(STALL_WINDOW_MS);
    expect(auto.onStall(RUNGS)).toBeUndefined();
    tick(4_000);
    expect(auto.onStall(RUNGS)?.label).toBe('720p');

    const lowest = setup(480);
    lowest.auto.pick(RUNGS);
    lowest.tick(1);
    expect(lowest.auto.onStall(RUNGS)).toBeUndefined();
    lowest.tick(1);
    expect(lowest.auto.onStall(RUNGS)).toBeUndefined();
  });

  test('steps up one height only once the connection has carried it for STEP_UP_AFTER_MS, and drops the timer on a slow reading', () => {
    const { auto, tick } = setup(480);
    const start = auto.pick(RUNGS);
    auto.loaded(0);
    tick(2_000);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 1, currentTime: 1 })).toBeUndefined();
    tick(2_000);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 25, currentTime: 2 })).toBeUndefined();
    tick(STEP_UP_AFTER_MS - 1);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 40, currentTime: 16 })).toBeUndefined();
    tick(1);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 40, currentTime: 16 })?.label).toBe('720p');

    const dropped = setup(480);
    const droppedStart = dropped.auto.pick(RUNGS);
    dropped.auto.loaded(0);
    dropped.tick(2_000);
    dropped.auto.onReading(RUNGS, droppedStart, { bufferedEnd: 1, currentTime: 1 });
    dropped.tick(2_000);
    dropped.auto.onReading(RUNGS, droppedStart, { bufferedEnd: 25, currentTime: 2 });
    dropped.tick(10_000);
    dropped.auto.onReading(RUNGS, droppedStart, { bufferedEnd: 25, currentTime: 12 });
    dropped.tick(STEP_UP_AFTER_MS);
    expect(dropped.auto.onReading(RUNGS, droppedStart, { bufferedEnd: 25, currentTime: 27 })).toBeUndefined();
  });

  test('after a step down, no step up during cooldown, then steps up once carried for STEP_UP_AFTER_MS', () => {
    const { auto, tick } = setup(720);
    auto.pick(RUNGS);
    tick(1);
    auto.onStall(RUNGS);
    tick(1);
    const stepped = auto.onStall(RUNGS);
    expect(stepped?.label).toBe('480p');
    auto.loaded(0);
    for (let elapsed = 2_000; elapsed < NO_STEP_UP_AFTER_STEP_DOWN_MS; elapsed += 2_000) {
      tick(2_000);
      expect(auto.onReading(RUNGS, stepped, { bufferedEnd: elapsed / 100, currentTime: elapsed / 1000 })).toBeUndefined();
    }
    tick(2_000);
    expect(auto.onReading(RUNGS, stepped, { bufferedEnd: 100, currentTime: 62 })).toBeUndefined();
    tick(STEP_UP_AFTER_MS);
    expect(auto.onReading(RUNGS, stepped, { bufferedEnd: 200, currentTime: 77 })?.label).toBe('720p');
  });

  test('a height picked by hand is never stepped on stalls', () => {
    const { auto, tick } = setup(1080);
    auto.pick(RUNGS);
    auto.release();
    tick(1);
    expect(auto.onStall(RUNGS)).toBeUndefined();
    tick(1);
    expect(auto.onStall(RUNGS)).toBeUndefined();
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

  test("the first measurement counts from the source's first frame, not its slow start", () => {
    const { auto, tick } = setup();
    const start = auto.pick(RUNGS);
    auto.loaded(0);
    tick(2_000);
    auto.firstFrame({ bufferedEnd: 2, currentTime: 0 });
    tick(2_000);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: 8, currentTime: 0 })?.label).toBe('1080p');
  });

  test('a buffer already full at the first frame is measured from the load, and a full buffer stops measuring', () => {
    const { auto, tick } = setup();
    const start = auto.pick(RUNGS);
    auto.loaded(0);
    tick(1_000);
    auto.firstFrame({ bufferedEnd: FULL_BUFFER_SECONDS + 5, currentTime: 0 });
    tick(2_000);
    expect(auto.onReading(RUNGS, start, { bufferedEnd: FULL_BUFFER_SECONDS + 6, currentTime: 1 })?.label).toBe('1080p');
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

  test('a long seek forward or backward on a slow connection does not step up', () => {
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
    tick(2_000);
    expect(auto.onReading(RUNGS, playing, { bufferedEnd: 14, currentTime: 10 })).toBeUndefined();
  });

  test('one fast burst after a slow reading does not step up, while sustained fast readings blend upward', () => {
    const { auto, tick } = setup(480);
    const playing = auto.pick(RUNGS);
    auto.loaded(0);
    tick(2_000);
    auto.onReading(RUNGS, playing, { bufferedEnd: 2, currentTime: 1 });
    tick(2_000);
    expect(auto.onReading(RUNGS, playing, { bufferedEnd: 18, currentTime: 2 })).toBeUndefined();
    auto.release();
    expect(auto.pick(RUNGS)?.label).toBe('480p');

    auto.loaded(0);
    tick(2_000);
    auto.onReading(RUNGS, playing, { bufferedEnd: 16, currentTime: 1 });
    auto.release();
    expect(auto.pick(RUNGS)?.label).toBe('720p');
  });
});
