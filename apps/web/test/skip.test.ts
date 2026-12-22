import type { Markers, PlayAudio, PlayerUnitRow } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { reactive, ref } from 'vue';

import type { HeightSwitch, PlayerScreen } from '../lib/playerSession';
import { COUNTDOWN_SECONDS, playOn, STILL_WATCHING_AFTER } from '../lib/playOn';
import { scrubMarks, skipAt, skipping } from '../lib/skip';
import { dto, playing } from './fakePlayer';

const MARKERS: Markers = {
  intro: { startSeconds: 112, endSeconds: 202.4567891, source: 'fingerprint' },
  credits: { startSeconds: 2730, endSeconds: 2800, source: 'chapters' },
};
const DURATION = 2832;

const NEXT: PlayerUnitRow = {
  unitId: 'unit-2' as PlayerUnitRow['unitId'],
  kind: 'episode',
  season: 1,
  episode: 2,
  durationSeconds: DURATION,
  watch: { watched: false, resumeSeconds: null },
  state: { name: 'playable' },
};

function setup() {
  const player = reactive({
    screen: 'playing' as PlayerScreen,
    heightSwitch: undefined as HeightSwitch | undefined,
    markers: MARKERS,
    currentTime: 0,
    get reachedTime(): number {
      return player.currentTime;
    },
    seekTo(seconds: number) {
      player.currentTime = seconds;
      return Promise.resolve();
    },
    finish() {
      player.screen = 'ended';
      return Promise.resolve();
    },
  });
  const viewer = reactive({ seeking: false, inMenu: false });
  const ended = ref(false);
  const end = playOn(ended, ref({ name: 'playable' as const, unit: NEXT }), () => undefined);
  const { skip, press } = skipping(() => player, end, { seeking: () => viewer.seeking, inMenu: () => viewer.inMenu });
  return { player, viewer, ended, end, press, label: () => skip.value?.label };
}

describe('the skip button', () => {
  test('shows from the start of the intro or the credits to its end, and nowhere when nothing was found', () => {
    const shown = [0, 111.9, 112, 200, 202.5, 2729, 2730, 2799, 2800, 2831].map((seconds) => skipAt(MARKERS, seconds)?.label);
    expect(shown).toEqual([undefined, undefined, 'Skip intro', 'Skip intro', undefined, undefined, 'Skip credits', 'Skip credits', undefined, undefined]);
    expect(skipAt({}, 150)).toBeUndefined();
  });

  test('is gone after a skip, also where the browser rounds the sought second down', () => {
    const { player, press, label } = setup();
    player.currentTime = 150;
    expect(label()).toBe('Skip intro');
    press();
    expect(player.currentTime).toBe(MARKERS.intro!.endSeconds);
    player.currentTime = 202.456;
    expect(label()).toBeUndefined();
  });

  test('neither comes nor goes while the Viewer seeks, then follows where they landed', () => {
    const { player, viewer, label } = setup();
    expect(label()).toBeUndefined();
    viewer.seeking = true;
    player.currentTime = 150;
    expect(label()).toBeUndefined();
    viewer.seeking = false;
    expect(label()).toBe('Skip intro');
    viewer.seeking = true;
    player.currentTime = 300;
    expect(label()).toBe('Skip intro');
    viewer.seeking = false;
    expect(label()).toBeUndefined();
  });

  test('hides under a menu, a change of quality and every screen but the playing one', () => {
    const { player, viewer, label } = setup();
    player.currentTime = 150;
    viewer.inMenu = true;
    expect(label()).toBeUndefined();
    viewer.inMenu = false;
    expect(label()).toBe('Skip intro');
    player.heightSwitch = { to: '720p' };
    expect(label()).toBeUndefined();
    player.heightSwitch = undefined;
    player.screen = 'dropped';
    expect(label()).toBeUndefined();
  });

  test('is gone after a skip in a remux, which plays from the keyframe before the intro ends, and back when the Viewer seeks into the intro', async () => {
    const japanese: PlayAudio = { remuxUrl: '/v1/file/ja', language: 'ja', channels: 2, default: true, inPlainFile: false };
    const { session, video } = await playing(0, { play: { ...dto('/v1/file/a'), audio: [japanese], markers: MARKERS } });
    const { skip, press } = skipping(() => reactive(session), { touched: () => undefined }, { seeking: () => false, inMenu: () => false });
    const opensAndPlays = (seconds: number) => {
      video.currentTime = 0;
      video.fire('loadedmetadata');
      video.fire('playing');
      video.currentTime = seconds;
      video.fire('timeupdate');
    };
    const sought = async (seconds: number) => {
      await session.seekTo(seconds);
      opensAndPlays(0);
    };

    await sought(150);
    expect(skip.value?.label).toBe('Skip intro');
    press();
    await vi.waitFor(() => expect(session.playback.value?.url).toContain('t=202.457'));
    expect(skip.value).toBeUndefined();
    opensAndPlays(0.5);
    expect(session.currentTime.value).toBe(200.5);
    expect(skip.value).toBeUndefined();

    await sought(201);
    expect(session.currentTime.value).toBe(200);
    expect(skip.value?.label).toBe('Skip intro');
  });

  describe('on the credits', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    test('counts as a touch, so the countdown opens where "Still watching?" was due', () => {
      const { player, ended, end, press } = setup();
      for (let n = 0; n < STILL_WATCHING_AFTER; n++) {
        ended.value = true;
        vi.advanceTimersByTime(COUNTDOWN_SECONDS * 1000);
        ended.value = false;
      }
      player.currentTime = 2740;
      press();
      ended.value = player.screen === 'ended';
      expect(end.screen.value).toEqual({ name: 'countdown', unit: NEXT, secondsLeft: COUNTDOWN_SECONDS });
    });
  });
});

describe('the marks on the scrubber', () => {
  test('mark the stretches that get a button, once the length is known', () => {
    const markers: Markers = {
      intro: { startSeconds: 100, endSeconds: 200, source: 'chapters' },
      credits: { startSeconds: 900, endSeconds: 950, source: 'chapters' },
    };
    expect(scrubMarks(markers, 1000)).toEqual([
      { name: 'intro', from: 0.1, to: 0.2, opensLine: false, closesLine: false },
      { name: 'credits', from: 0.9, to: 0.95, opensLine: false, closesLine: false },
    ]);
    expect(scrubMarks({}, 1000)).toEqual([]);
    expect(scrubMarks(markers, 0)).toEqual([]);
  });

  test('a stretch that opens or closes the file runs into the end of the line', () => {
    const markers: Markers = {
      intro: { startSeconds: 0, endSeconds: 90, source: 'chapters' },
      credits: { startSeconds: 900, endSeconds: 1000.02, source: 'chapters' },
    };
    expect(scrubMarks(markers, 1000)).toMatchObject([
      { from: 0, opensLine: true, closesLine: false },
      { from: 0.9, to: 1, opensLine: false, closesLine: true },
    ]);
  });
});
