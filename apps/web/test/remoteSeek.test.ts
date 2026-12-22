import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { effectScope, nextTick, reactive } from 'vue';

import { remoteSeek, SEEK_LINE_HIDE_MS } from '../lib/remoteSeek';
import { dto, type FakeVideo, playing } from './fakePlayer';

async function setup() {
  const { session, video } = await playing(600, { play: dto('/v1/file/a') });
  const scope = effectScope();
  const player = reactive(session);
  const seek = scope.run(() => remoteSeek(() => player))!;
  return { video, player, seek, dispose: () => scope.stop() };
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
});
