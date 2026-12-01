import type { PlayDto, PlayResult, PlaySourceFormat, PlaySubtitle, WatchResult } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { DROPPED_AFTER_MS, RENEW_BEFORE_EXPIRY_MS, SAVE_EVERY_MS } from '../lib/player';
import { READ_EVERY_MS } from '../lib/playerAuto';
import { isOverlay, playerSession, type PlayerLinks, type PlayerScreen } from '../lib/playerSession';

class FakeVideo extends EventTarget {
  public currentTime = 0;
  public duration = 3600;
  public paused = true;
  public textTracks: TextTrack[] = [];
  public seeking = false;
  public bufferedEnd = 0;

  public get buffered(): TimeRanges {
    return { length: 1, start: () => 0, end: () => this.bufferedEnd };
  }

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

const dto = (url: string): PlayDto => ({
  sources: [{ fileId: 'primary', url, format: null }],
  rungDue: false,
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
    decodes: (format) => format?.video.codec === 'h264',
    settledHeight: { get: () => settled.at(-1), set: (height) => settled.push(height) > 0 },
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

let settled: number[];

beforeEach(() => {
  settled = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const h264 = (heightClass: number, bitRateKbps: number): PlaySourceFormat => ({
  container: 'mp4',
  heightClass,
  bitRateKbps,
  video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' },
});
const UHD_HEVC: PlaySourceFormat = { container: 'matroska', heightClass: 2160, bitRateKbps: 40_000, video: { codec: 'hevc', bitDepth: 10, hdr: 'hdr10' } };
const ENGLISH: PlaySubtitle = { url: '/v1/subtitle/en', label: 'English', language: 'en', default: true, forced: false };

const ladder = (link: string, rungs = [1080, 720, 480], rungDue = false): PlayDto => ({
  ...dto(`/${link}/primary`),
  sources: [
    { fileId: 'primary', url: `/${link}/primary`, format: UHD_HEVC },
    ...rungs.map((height) => ({ fileId: `rung-${height}`, url: `/${link}/${height}`, format: h264(height, height * 3) })),
  ],
  rungDue,
  subtitles: [ENGLISH],
});

describe('the height the Player plays', () => {
  test("on a first play Auto starts at 720p of the heights this device decodes, and the Primary it can't decode is not offered", async () => {
    const { session } = await playing(0, { play: ladder('a') });
    expect(session.playback.value?.url).toBe('http://stream/a/720');
    expect(session.heights.value.map(({ label }) => label)).toEqual(['1080p', '720p', '480p']);
    expect(session.quality.value).toBe('Auto (720p)');
    expect(settled).toEqual([720]);
  });

  test('Auto starts where it last settled in this browser', async () => {
    settled = [1080];
    const { session } = await playing(0, { play: ladder('a') });
    expect(session.playback.value?.url).toBe('http://stream/a/1080');
  });

  test("a height picked by hand plays from the same second and keeps the Primary's subtitle track", async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    const subtitle = session.playback.value?.subtitle;
    expect(subtitle?.url).toBe('http://stream/v1/subtitle/en');
    video.currentTime = 754;
    session.choose(480);
    expect(session.playback.value).toMatchObject({ url: 'http://stream/a/480', subtitle });
    expect(session.quality.value).toBe('480p');
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(754);
  });

  test('on repeated stalls Auto steps down one height at the same position', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 300;
    video.fire('waiting');
    video.fire('playing');
    expect(session.playback.value?.url).toBe('http://stream/a/720');
    video.fire('waiting');
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    expect(session.quality.value).toBe('Auto (480p)');
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(300);
  });

  test('a stall while seeking is not the connection', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.seeking = true;
    video.fire('waiting');
    video.fire('waiting');
    expect(session.playback.value?.url).toBe('http://stream/a/720');
  });

  test('a height picked by hand holds through stalls until the play ends', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    session.choose(1080);
    video.fire('loadedmetadata');
    video.fire('playing');
    video.fire('waiting');
    video.fire('playing');
    video.fire('waiting');
    expect(session.playback.value?.url).toBe('http://stream/a/1080');
    expect(session.quality.value).toBe('1080p');
  });

  test('a picked height holds when the link renews', async () => {
    const { session, video } = await playing(0, { play: ladder('a') }, { play: ladder('b') });
    session.choose(1080);
    video.fire('loadedmetadata');
    video.fire('playing');
    video.fire('error');
    await vi.waitFor(() => expect(session.playback.value?.url).toBe('http://stream/b/1080'));
  });

  test("a device on a fast connection whose decoder lacks the Primary's codec gets the 1080p Rung, not 720p", async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 2;
    video.bufferedEnd = 60;
    vi.advanceTimersByTime(READ_EVERY_MS);
    expect(session.playback.value?.url).toBe('http://stream/a/1080');
    expect(session.quality.value).toBe('Auto (1080p)');
    expect(settled).toEqual([720, 1080]);
  });

  const read = (video: FakeVideo, played: number, fetched: number) => {
    video.currentTime += played;
    video.bufferedEnd += fetched;
    vi.advanceTimersByTime(READ_EVERY_MS);
  };

  test("Auto steps up once the stream's own reads show the connection carries the next height", async () => {
    settled = [480];
    const { session, video } = await playing(0, { play: ladder('a') });
    read(video, 2, 2);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    for (let reading = 0; reading < 20 && session.playback.value?.url.endsWith('/480'); reading++) read(video, 2, 6);
    expect(session.playback.value?.url).toBe('http://stream/a/720');
  });

  test('a seek far ahead on a slow connection is no download, and Auto holds', async () => {
    settled = [480];
    const { session, video } = await playing(0, { play: ladder('a') });
    read(video, 2, 2);
    video.currentTime = 300;
    video.bufferedEnd = 300;
    for (let reading = 0; reading < 20; reading++) read(video, 2, 2.5);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
  });

  test('a file that fails before it plays gives way to another height, then to the Primary; with none left, it cannot be played', async () => {
    const { fake } = links({ play: ladder('a', [720, 480]) });
    const session = playerSession(0, fake);
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('error');
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    video.fire('error');
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
    expect(session.quality.value).toBe('Auto');
    video.fire('error');
    expect(session.screen.value).toBe('cantPlay');
  });

  test('a Primary that fails gives way to the Rung of its own height', async () => {
    const play: PlayDto = {
      ...ladder('a', [720, 480]),
      sources: [{ fileId: 'primary', url: '/a/primary', format: h264(720, 3000) }, ...ladder('a', [720, 480]).sources.slice(1)],
    };
    const { fake } = links({ play });
    const session = playerSession(0, fake);
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
    video.fire('error');
    expect(session.playback.value?.url).toBe('http://stream/a/720');
  });

  test('a file that failed before it played is not tried again on the renewed link', async () => {
    const { fake } = links({ play: ladder('a', [720, 480]) }, { play: ladder('b', [720, 480]) });
    const session = playerSession(0, fake);
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('error');
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    video.fire('loadedmetadata');
    video.fire('playing');
    video.fire('error');
    await vi.waitFor(() => expect(session.playback.value?.url).toBe('http://stream/b/480'));
    expect(session.heights.value.map(({ label }) => label)).toEqual(['480p']);
  });

  test('with only one height to offer, there is no choice to make', async () => {
    const { session } = await playing(0, { play: ladder('a', [720]) });
    expect(session.heights.value.map(({ label }) => label)).toEqual(['720p']);
  });
});

describe('Preparing for this device', () => {
  test('shows when this device decodes nothing ready and a Rung is due', async () => {
    const { fake } = links({ play: ladder('a', [], true) });
    const session = playerSession(0, fake);
    await session.start();
    expect(session.screen.value).toBe('preparing');
    expect(session.playback.value).toBeUndefined();
  });

  test('with no Rung due, the Player tries the Primary as it always did', async () => {
    const { session } = await playing(0, { play: ladder('a', []) });
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
  });

  test('mid-play, an upgrade that removes the playing file and leaves nothing here shows it, at the kept position', async () => {
    const { session, video, saved } = await playing(0, { play: ladder('a') }, { play: ladder('b', [], true) });
    video.currentTime = 600;
    video.fire('error');
    await vi.waitFor(() => expect(session.screen.value).toBe('preparing'));
    session.stop();
    expect(saved.at(-1)).toBe(600);
  });
});

describe('the Player session', () => {
  test('opens the link at the start point and saves the position as it plays', async () => {
    const { session, video, saved } = await playing(120, { play: dto('/v1/file/a') });
    expect(session.playback.value?.url).toBe('http://stream/v1/file/a');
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
    await vi.waitFor(() => expect(session.playback.value?.url).toBe('http://stream/v1/file/b'));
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
    await vi.waitFor(() => expect(session.playback.value?.url).toBe('http://stream/v1/file/b'));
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
    await vi.waitFor(() => expect(session.playback.value?.url).toBe('http://stream/v1/file/b'));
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
    const screens: PlayerScreen[] = ['loading', 'playing', 'dropped', 'cantPlay', 'notSetUp', 'preparing', 'ended'];
    expect(screens.map(isOverlay)).toEqual([false, false, true, true, true, true, true]);
  });
});
