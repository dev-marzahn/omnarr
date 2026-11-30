import type { PlayDto, PlayResult, WatchResult } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { DROPPED_AFTER_MS, RENEW_BEFORE_EXPIRY_MS, SAVE_EVERY_MS } from '../lib/player';
import { isOverlay, playerSession, type PlayerLinks, type PlayerScreen } from '../lib/playerSession';

class FakeVideo extends EventTarget {
  public currentTime = 0;
  public duration = 3600;
  public paused = true;
  public textTracks: TextTrack[] = [];

  public play() {
    this.paused = false;
    return Promise.resolve();
  }

  public pause() {
    this.paused = true;
    this.fire('pause');
  }

  public fire(type: string) {
    this.dispatchEvent(new Event(type));
  }
}

const LINKS_EXPIRE_IN_MS = 6 * 60 * 60 * 1000;

const dto = (fileUrl: string): PlayDto => ({
  fileUrl,
  sources: [{ url: fileUrl, format: null }],
  subtitles: [],
  linksExpireInMs: LINKS_EXPIRE_IN_MS,
  durationSeconds: 3600,
  resumeSeconds: null,
  watched: false,
});

function links(...results: PlayResult[]) {
  const saved: number[] = [];
  const play = vi.fn(() => Promise.resolve(results.shift()));
  const fake: PlayerLinks = {
    play,
    savePosition: (seconds) => {
      saved.push(seconds);
      return Promise.resolve<WatchResult>({ watched: false, resumeSeconds: seconds });
    },
    streamUrl: (url) => `http://stream${url}`,
  };
  return { fake, play, saved };
}

async function playing(startAt: number, ...results: PlayResult[]) {
  const { fake, play, saved } = links(...results);
  const session = playerSession(startAt, fake);
  const video = new FakeVideo();
  session.attach(video);
  await session.start();
  video.fire('loadedmetadata');
  video.fire('playing');
  return { session, video, play, saved };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the Player session', () => {
  test('opens the link at the start point and saves the position as it plays', async () => {
    const { session, video, saved } = await playing(120, { play: dto('/v1/file/a') });
    expect(session.playback.value?.fileUrl).toBe('http://stream/v1/file/a');
    expect(video.currentTime).toBe(120);
    expect(session.screen.value).toBe('playing');
    video.currentTime = 130;
    vi.advanceTimersByTime(SAVE_EVERY_MS);
    expect(saved).toEqual([130]);
  });

  test('an error after the link played renews it and resumes at the same time', async () => {
    const { session, video, play } = await playing(0, { play: dto('/v1/file/a') }, { play: dto('/v1/file/b') });
    video.currentTime = 754;
    video.fire('error');
    await vi.waitFor(() => expect(session.playback.value?.fileUrl).toBe('http://stream/v1/file/b'));
    expect(play).toHaveBeenCalledTimes(2);
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(754);
    expect(session.screen.value).toBe('playing');
  });

  test('an error before the link played means it cannot be played', async () => {
    const { fake, play } = links({ play: dto('/v1/file/a') });
    const session = playerSession(0, fake);
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('error');
    expect(session.screen.value).toBe('cantPlay');
    expect(play).toHaveBeenCalledTimes(1);
  });

  test('a refused or failed play request shows its screen', async () => {
    const notSetUp = playerSession(0, links({ error: 'streamNotSetUp' }).fake);
    await notSetUp.start();
    expect(notSetUp.screen.value).toBe('notSetUp');
    const failing = playerSession(0, { ...links().fake, play: () => Promise.reject(new Error('offline')) });
    await failing.start();
    expect(failing.screen.value).toBe('cantPlay');
  });

  test('a stall on a link far from its expiry keeps the link, then drops the connection after a minute, and Retry renews it at the same time', async () => {
    const { session, video, play } = await playing(0, { play: dto('/v1/file/a') }, { play: dto('/v1/file/b') });
    video.currentTime = 300;
    video.fire('timeupdate');
    video.fire('waiting');
    expect(session.buffering.value).toBe(true);
    vi.advanceTimersByTime(DROPPED_AFTER_MS - 1);
    expect(play).toHaveBeenCalledTimes(1);
    expect(session.screen.value).toBe('playing');
    vi.advanceTimersByTime(1);
    expect(session.screen.value).toBe('dropped');
    expect(video.paused).toBe(true);
    await session.retry();
    expect(play).toHaveBeenCalledTimes(2);
    expect(session.screen.value).toBe('playing');
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(300);
  });

  test('a stall once the link nears its expiry renews it at once, at the same time, as an expired link only stalls in Safari', async () => {
    const { session, video } = await playing(0, { play: dto('/v1/file/a') }, { play: dto('/v1/file/b') });
    vi.setSystemTime(Date.now() + LINKS_EXPIRE_IN_MS - RENEW_BEFORE_EXPIRY_MS);
    video.currentTime = 300;
    video.fire('waiting');
    vi.advanceTimersByTime(0);
    await vi.waitFor(() => expect(session.playback.value?.fileUrl).toBe('http://stream/v1/file/b'));
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(300);
  });

  test('a stall that outlasts the link renews it as it nears its expiry', async () => {
    const { session, video, play } = await playing(0, { play: dto('/v1/file/a') }, { play: dto('/v1/file/b') });
    vi.setSystemTime(Date.now() + LINKS_EXPIRE_IN_MS - RENEW_BEFORE_EXPIRY_MS - 5_000);
    video.fire('waiting');
    vi.advanceTimersByTime(4_999);
    expect(play).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(session.playback.value?.fileUrl).toBe('http://stream/v1/file/b'));
  });

  test('pausing during a stall stops the drop timer', async () => {
    const { session, video } = await playing(0, { play: dto('/v1/file/a') });
    video.fire('waiting');
    video.pause();
    vi.advanceTimersByTime(DROPPED_AFTER_MS * 2);
    expect(session.screen.value).toBe('playing');
    expect(session.buffering.value).toBe(false);
  });

  test('a failed save is dropped, and playing goes on', async () => {
    const { fake } = links({ play: dto('/v1/file/a') });
    const session = playerSession(0, { ...fake, savePosition: () => Promise.reject(new Error('offline')) });
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('playing');
    await expect(session.save(10)).resolves.toBeUndefined();
  });

  test('the end, the drop and the refusals cover the picture; loading and playing do not', () => {
    const screens: PlayerScreen[] = ['loading', 'playing', 'dropped', 'cantPlay', 'notSetUp', 'ended'];
    expect(screens.map(isOverlay)).toEqual([false, false, true, true, true, true]);
  });
});
