import type { PlayableSources, PlayerNext, PlayerUnitRow, PlaySourceFormat, ViewerUnitState } from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { ref } from 'vue';

import { COUNTDOWN_SECONDS, playOn, STILL_WATCHING_AFTER, upcoming, type Upcoming } from '../lib/playOn';

const TODAY = '2026-11-30';
const H264: PlaySourceFormat = { container: 'mp4', heightClass: 1080, video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' } };
const HEVC: PlaySourceFormat = { ...H264, video: { codec: 'hevc', bitDepth: 10, hdr: 'hdr10' } };
const decodesH264 = (format: PlaySourceFormat | null) => format?.video.codec === 'h264';

const row = (episode: number, state: ViewerUnitState = { name: 'playable' }): PlayerUnitRow => ({
  unitId: `unit-${episode}` as PlayerUnitRow['unitId'],
  kind: 'episode',
  season: 2,
  episode,
  title: `Episode ${episode}`,
  durationSeconds: 3000,
  watch: { watched: false, resumeSeconds: null },
  state,
});

const episode = (unit: PlayerUnitRow, playable?: PlayableSources): PlayerNext => ({ name: 'episode', unit, ...(playable && { playable }) });

describe('what comes after a play', () => {
  test('an episode this device plays is playable', () => {
    expect(upcoming(episode(row(8), { formats: [H264], rungDue: false }), decodesH264, TODAY)).toEqual({ name: 'playable', unit: row(8) });
  });

  test('an episode this device waits for says so in its sentence', () => {
    const preparing = upcoming(episode(row(8), { formats: [HEVC], rungDue: true }), decodesH264, TODAY);
    expect(preparing).toMatchObject({ name: 'waiting', sentence: 'S2 · E8 is being prepared for this device.', icon: 'i-lucide-hourglass' });
  });

  test('an episode not playable yet says why, and an air date that passed reads coming soon', () => {
    const sentences = (
      [{ name: 'comingSoon' }, { name: 'airs', airDate: '2026-12-04' }, { name: 'airs', airDate: '2026-11-29' }, { name: 'noAirDate' }] as ViewerUnitState[]
    ).map((state) => (upcoming(episode(row(1, state)), decodesH264, TODAY) as Extract<Upcoming, { name: 'waiting' }>).sentence);
    expect(sentences).toEqual(['S2 · E1 is coming soon.', 'S2 · E1 airs Fri 4 Dec.', 'S2 · E1 is coming soon.', 'S2 · E1 has no air date yet.']);
  });

  test("a playable episode that brings no sources can't be played right now", () => {
    expect(upcoming(episode(row(8)), decodesH264, TODAY)).toMatchObject({ name: 'waiting', sentence: "S2 · E8 can't be played right now." });
  });

  test('the end of a series and the end of a movie or special pass through', () => {
    expect(upcoming({ name: 'seriesDone' }, decodesH264, TODAY)).toEqual({ name: 'seriesDone' });
    expect(upcoming({ name: 'nothing' }, decodesH264, TODAY)).toEqual({ name: 'nothing' });
  });
});

describe('playing on', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(next: Upcoming | null = { name: 'playable', unit: row(8) }) {
    const ended = ref(false);
    const shown = ref<Upcoming | undefined>(next ?? undefined);
    const played: PlayerUnitRow[] = [];
    const on = playOn(ended, shown, (unit) => played.push(unit));
    const finish = () => {
      ended.value = true;
    };
    const playNextEpisode = () => {
      vi.advanceTimersByTime(COUNTDOWN_SECONDS * 1000);
      ended.value = false;
    };
    return { ended, shown, played, on, finish, playNextEpisode };
  }

  test('nothing shows while the episode plays', () => {
    const { on } = setup();
    expect(on.screen.value).toBeUndefined();
  });

  test('at the end the countdown runs from 10 and plays the next episode at zero', () => {
    const { on, played, finish } = setup();
    finish();
    expect(on.screen.value).toEqual({ name: 'countdown', unit: row(8), secondsLeft: 10 });
    vi.advanceTimersByTime(4000);
    expect(on.screen.value).toMatchObject({ secondsLeft: 6 });
    vi.advanceTimersByTime(6000);
    expect(played).toEqual([row(8)]);
  });

  test('cancel stops the countdown and stays on the finished episode, offering the next one', () => {
    const { on, played, finish } = setup();
    finish();
    vi.advanceTimersByTime(3000);
    on.cancel();
    vi.advanceTimersByTime(30_000);
    expect(played).toEqual([]);
    expect(on.counting.value).toBe(false);
    expect(on.screen.value).toEqual({ name: 'offer', unit: row(8), stillWatching: false });
    on.playNext();
    expect(played).toEqual([row(8)]);
  });

  test('play now plays at once', () => {
    const { on, played, finish } = setup();
    finish();
    on.playNext();
    expect(played).toEqual([row(8)]);
    vi.advanceTimersByTime(30_000);
    expect(played).toHaveLength(1);
  });

  test('no countdown when the next episode is not playable, after the last episode, or after a movie', () => {
    const waiting: Upcoming = { name: 'waiting', unit: row(8), sentence: 'S2 · E8 is coming soon.', icon: 'i-lucide-clock' };
    for (const next of [waiting, { name: 'seriesDone' } as const]) {
      const { on, played, finish } = setup(next);
      finish();
      vi.advanceTimersByTime(30_000);
      expect(on.screen.value).toEqual(next);
      expect(played).toEqual([]);
    }
    const movie = setup({ name: 'nothing' });
    movie.finish();
    expect(movie.on.screen.value).toEqual({ name: 'over' });
  });

  test('the countdown starts once the next episode is known, and stops if it stops being playable', () => {
    const { on, shown, played, finish } = setup(null);
    finish();
    expect(on.screen.value).toEqual({ name: 'over' });
    shown.value = { name: 'playable', unit: row(8) };
    expect(on.screen.value).toMatchObject({ name: 'countdown', secondsLeft: 10 });
    shown.value = { name: 'waiting', unit: row(8), sentence: 'S2 · E8 is coming soon.', icon: 'i-lucide-clock' };
    vi.advanceTimersByTime(30_000);
    expect(played).toEqual([]);
  });

  test("after three episodes that played on untouched, it asks if anyone's still watching", () => {
    const { on, played, finish, playNextEpisode } = setup();
    for (let n = 0; n < STILL_WATCHING_AFTER; n++) {
      finish();
      playNextEpisode();
    }
    finish();
    vi.advanceTimersByTime(30_000);
    expect(played).toHaveLength(STILL_WATCHING_AFTER);
    expect(on.screen.value).toEqual({ name: 'offer', unit: row(8), stillWatching: true });
    on.playNext();
    expect(played).toHaveLength(STILL_WATCHING_AFTER + 1);
  });

  test('a touch or key resets the run of untouched episodes', () => {
    const { on, finish, playNextEpisode } = setup();
    for (let n = 0; n < STILL_WATCHING_AFTER; n++) {
      finish();
      if (n === STILL_WATCHING_AFTER - 1) on.touched();
      playNextEpisode();
    }
    finish();
    expect(on.screen.value).toMatchObject({ name: 'countdown' });
  });

  test('leaving the Player stops the countdown', () => {
    const { on, played, finish } = setup();
    finish();
    on.dispose();
    vi.advanceTimersByTime(30_000);
    expect(played).toEqual([]);
  });
});
