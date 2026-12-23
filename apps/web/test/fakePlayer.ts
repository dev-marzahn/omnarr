import { noPreferences, type PlayDto, type PlayResult } from '@omnarr/contracts';
import { vi } from 'vite-plus/test';
import { watch } from 'vue';

import type { SettledHeight } from '../lib/playerAuto';
import { FIRST_PLAY, playerSession, type PlayerLinks, type PlayOn, type SavePosition } from '../lib/playerSession';

export class FakeVideo extends EventTarget {
  public currentTime = 0;
  public duration = 3600;
  public paused = true;
  public textTracks: TextTrack[] = [];
  public seeking = false;
  public bufferedEnd = 0;
  public loads = 0;
  private source = '';

  public set src(url: string) {
    if (url === this.source) return;
    this.source = url;
    this.paused = true;
  }

  public load() {
    this.loads++;
  }

  public get buffered(): TimeRanges {
    return { length: 1, start: () => 0, end: () => this.bufferedEnd };
  }

  public play() {
    this.paused = false;
    return Promise.resolve();
  }

  public pause() {
    if (this.paused) return;
    this.paused = true;
    this.fire('pause');
  }

  public fire(type: string) {
    this.dispatchEvent(new Event(type));
  }
}

export const LINKS_EXPIRE_IN_MS = 6 * 60 * 60 * 1000;

export const dto = (url: string): PlayDto => ({
  sources: [{ fileId: 'primary', url, format: null }],
  rungDue: false,
  subtitles: [],
  audio: [],
  preferences: noPreferences(),
  linksExpireInMs: LINKS_EXPIRE_IN_MS,
  durationSeconds: 3600,
  markers: {},
  resumeSeconds: null,
  watched: false,
});

const KEYFRAME_EVERY_SECONDS = 5;

export const settledIn = (heights: number[]): SettledHeight => ({ get: () => heights.at(-1), set: (height) => heights.push(height) > 0 });

export function links(...results: PlayResult[]) {
  const saved: number[] = [];
  const settled: number[] = [];
  const play = vi.fn(() => Promise.resolve(results.shift()));
  const remuxStart = vi.fn((url: string) => {
    const at = Number(new URL(url).searchParams.get('t'));
    return Promise.resolve(url.includes('broken') ? undefined : Math.floor(at / KEYFRAME_EVERY_SECONDS) * KEYFRAME_EVERY_SECONDS);
  });
  const savePosition: SavePosition = (seconds) => {
    saved.push(seconds);
    return Promise.resolve({ watched: false, resumeSeconds: seconds });
  };
  const fake: PlayerLinks = {
    play,
    savePosition,
    savePositionAsPageCloses: savePosition,
    streamUrl: (url) => `http://stream${url}`,
    decodes: (format) => format?.video.codec === 'h264',
    settledHeight: settledIn(settled),
    remuxStart,
    switchesAudioInPlace: false,
  };
  return { fake, play, saved, settled, remuxStart };
}

export async function playing(startAt: number, ...results: PlayResult[]) {
  return playingWith({}, startAt, ...results);
}

export async function playingWith(overrides: Partial<PlayerLinks>, startAt: number, ...results: PlayResult[]) {
  return playingOn(FIRST_PLAY, overrides, startAt, ...results);
}

export async function playingOn(playOn: PlayOn, overrides: Partial<PlayerLinks>, startAt: number, ...results: PlayResult[]) {
  const { fake, play, saved, settled, remuxStart } = links(...results);
  const session = playerSession(startAt, { ...fake, ...overrides }, playOn);
  const video = new FakeVideo();
  session.attach(video);
  watch(
    () => session.playback.value?.url,
    (url) => {
      if (url) video.src = url;
    },
    { flush: 'sync' },
  );
  await session.start();
  video.fire('loadedmetadata');
  video.fire('playing');
  return { session, video, play, saved, settled, remuxStart };
}
