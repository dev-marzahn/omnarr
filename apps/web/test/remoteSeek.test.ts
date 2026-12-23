import type { Markers } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { effectScope, nextTick, reactive } from 'vue';

import { remoteSeek, SEEK_LINE_HIDE_MS } from '../lib/remoteSeek';
import { skipping } from '../lib/skip';
import { dto, type FakeVideo, playing } from './fakePlayer';

const DURATION = 3600;
const MARKERS: Markers = {
  intro: { startSeconds: 100, endSeconds: 165.7, source: 'chapters' },
  credits: { startSeconds: 3000, endSeconds: 3100, source: 'chapters' },
};

async function setup(startAt = 600) {
  const { session, video } = await playing(startAt, { play: { ...dto('/v1/file/a'), markers: MARKERS, durationSeconds: DURATION } });
  video.fire('timeupdate');
  const scope = effectScope();
  const player = reactive(session);
  const { seek, skip } = scope.run(() => {
    const seek = remoteSeek(() => player);
    const { press } = skipping(() => player, { touched: () => undefined }, { seeking: () => seek.keyDown.value, inMenu: () => false });
    return { seek, skip: () => seek.skip(press) };
  })!;
  return { video, player, seek, skip, dispose: () => scope.stop() };
}

async function fire(video: FakeVideo, ...types: string[]) {
  for (const type of types) {
    video.fire(type);
    await nextTick();
  }
}

async function lands(video: FakeVideo) {
  video.seeking = false;
  await fire(video, 'seeked', 'playing');
}

describe('seeking by remote', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('presses while the Player buffers after a seek add up, and the seek line stays until the last one has landed', async () => {
    const { video, player, seek, dispose } = await setup();
    for (let press = 0; press < 5; press++) {
      seek.press(1, false);
      video.seeking = true;
      await fire(video, 'waiting');
      vi.advanceTimersByTime(SEEK_LINE_HIDE_MS);
    }
    expect(player.currentTime).toBe(650);
    expect([seek.lineShown.value, seek.movedBy.value, seek.landing.value]).toEqual([true, 50, true]);

    await lands(video);
    expect([seek.lineShown.value, seek.landing.value]).toEqual([true, false]);
    vi.advanceTimersByTime(SEEK_LINE_HIDE_MS);
    expect([seek.lineShown.value, seek.movedBy.value]).toEqual([false, 0]);
    dispose();
  });

  test('a press just as the seek before it lands is still landing when its own buffering starts', async () => {
    const { video, seek, dispose } = await setup();
    seek.press(1, false);
    video.seeking = true;
    await fire(video, 'waiting');

    seek.press(1, false);
    await fire(video, 'seeked', 'playing', 'waiting');
    expect(seek.landing.value).toBe(true);
    await lands(video);
    expect(seek.landing.value).toBe(false);
    dispose();
  });

  test('the steps of a held key grow from 10 s to 30 s to 60 s, and start at 10 s again once it is let go', async () => {
    const { player, seek, dispose } = await setup();
    const stepOf = (held: boolean) => {
      const from = player.currentTime;
      seek.press(1, held);
      return player.currentTime - from;
    };
    const steps = [stepOf(false)];
    for (let heldMs = 0; heldMs < 5000; heldMs += 500) {
      vi.advanceTimersByTime(500);
      steps.push(stepOf(true));
    }
    expect([...new Set(steps)]).toEqual([10, 30, 60]);
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));

    seek.release();
    expect([stepOf(false), stepOf(false)]).toEqual([10, 10]);
    dispose();
  });

  test('buffering after a seek has played on is not that seek landing', async () => {
    const { video, seek, dispose } = await setup();
    seek.press(-1, false);
    video.seeking = true;
    await fire(video, 'waiting');
    await lands(video);
    await fire(video, 'waiting');
    expect(seek.landing.value).toBe(false);
    dispose();
  });

  test('the line counts what the presses moved: it stops at the start of the file and counts on from there', async () => {
    const { video, player, seek, dispose } = await setup(165.7);
    seek.press(-1, false);
    while (player.currentTime > 0) {
      vi.advanceTimersByTime(500);
      seek.press(-1, true);
    }
    expect(seek.movedBy.value).toBe(-165);

    for (let repeat = 0; repeat < 20; repeat++) {
      video.currentTime = 0.2;
      await fire(video, 'timeupdate');
      seek.press(-1, true);
    }
    expect([player.currentTime, seek.movedBy.value]).toEqual([0, -165]);

    seek.release();
    seek.press(1, false);
    expect(player.currentTime).toBe(10);
    expect(seek.movedBy.value).toBe(-155);
    dispose();
  });

  test('the line stops counting at the end of the file', async () => {
    const { player, seek, dispose } = await setup(DURATION - 15);
    for (let press = 0; press < 3; press++) seek.press(1, false);
    expect([player.currentTime, seek.movedBy.value]).toEqual([DURATION, 15]);
    dispose();
  });
});

describe('Skip intro by remote', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('its buffering is a seek landing without a seek line, and a press meanwhile seeks from the end of the intro', async () => {
    const { video, player, seek, skip, dispose } = await setup(120);
    skip();
    video.seeking = true;
    await fire(video, 'waiting');
    expect([player.currentTime, seek.landing.value, seek.lineShown.value]).toEqual([165.7, true, false]);

    seek.press(1, false);
    expect(player.currentTime).toBeCloseTo(175.7);
    expect([seek.lineShown.value, seek.movedBy.value]).toEqual([true, 10]);
    dispose();
  });

  test('buffering after the skip has played on is not the skip landing', async () => {
    const { video, seek, skip, dispose } = await setup(120);
    skip();
    video.seeking = true;
    await fire(video, 'waiting');
    await lands(video);
    expect([seek.landing.value, seek.lineShown.value]).toEqual([false, false]);
    await fire(video, 'waiting');
    expect(seek.landing.value).toBe(false);
    dispose();
  });

  test.each([
    { when: 'while that press still lands', pressLands: false },
    { when: 'after that press has landed', pressLands: true },
  ])('a seek line from an earlier press hides on time, however long the skip takes to land: skipped $when', async ({ pressLands }) => {
    const { video, seek, skip, dispose } = await setup(120);
    seek.press(1, false);
    video.seeking = true;
    await fire(video, 'waiting');
    seek.release();
    if (pressLands) await lands(video);
    skip();
    video.seeking = true;
    await fire(video, 'waiting');
    vi.advanceTimersByTime(SEEK_LINE_HIDE_MS - 1);
    await lands(video);
    expect(seek.lineShown.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(seek.lineShown.value).toBe(false);
    dispose();
  });

  test('Skip credits, which ends the episode instead of seeking, leaves nothing landing', async () => {
    const { player, seek, skip, dispose } = await setup(3050);
    skip();
    expect([player.screen, seek.landing.value]).toEqual(['ended', false]);
    dispose();
  });
});
