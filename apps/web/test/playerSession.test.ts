import {
  type Markers,
  noPreferences,
  type PlayAudio,
  type PlayDto,
  type PlayResult,
  type PlaySourceFormat,
  type PlaySubtitle,
  type ViewerPreferences,
  type WatchResult,
} from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { DROPPED_AFTER_MS, RENEW_BEFORE_EXPIRY_MS, SAVE_EVERY_MS } from '../lib/player';
import { READ_EVERY_MS } from '../lib/playerAuto';
import { BUSY_TRIES, BUSY_WAIT_MS } from '../lib/playerRemux';
import { frameToHold, isOverlay, playerSession, switchScreen, type PlayerScreen } from '../lib/playerSession';
import { dto, FakeVideo, links, LINKS_EXPIRE_IN_MS, playing, playingOn, playingWith, settledIn } from './fakePlayer';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const h264 = (heightClass: number, bitRateKbps: number): PlaySourceFormat => ({
  container: 'mp4',
  heightClass,
  bitRateKbps,
  video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' },
});
const UHD_HEVC: PlaySourceFormat = { container: 'matroska', heightClass: 2160, bitRateKbps: 40_000, video: { codec: 'hevc', bitDepth: 10, hdr: 'hdr10' } };
const ENGLISH: PlaySubtitle = { url: '/v1/subtitle/en', label: 'English', language: 'en', default: true, forced: false, hearingImpaired: false };
const ENGLISH_SUBTITLES: ViewerPreferences = { audioLanguages: [], subtitleLanguages: ['en'], showSubtitles: 'always' };

const ladder = (link: string, rungs = [1080, 720, 480], rungDue = false): PlayDto => ({
  ...dto(`/${link}/primary`),
  sources: [
    { fileId: 'primary', url: `/${link}/primary`, format: UHD_HEVC },
    ...rungs.map((height) => ({ fileId: `rung-${height}`, url: `/${link}/${height}`, format: h264(height, height * 3) })),
  ],
  rungDue,
  subtitles: [ENGLISH],
  preferences: ENGLISH_SUBTITLES,
});

describe('the height the Player plays', () => {
  test("on a first play Auto starts at 720p of the heights this device decodes, and the Primary it can't decode is not offered", async () => {
    const { session, settled } = await playing(0, { play: ladder('a') });
    expect(session.playback.value?.url).toBe('http://stream/a/720');
    expect(session.heights.value.map(({ label }) => label)).toEqual(['1080p', '720p', '480p']);
    expect(session.quality.value).toBe('Auto (720p)');
    expect(settled).toEqual([720]);
  });

  test('Auto starts where it last settled in this browser', async () => {
    const { session } = await playingWith({ settledHeight: settledIn([1080]) }, 0, { play: ladder('a') });
    expect(session.playback.value?.url).toBe('http://stream/a/1080');
  });

  test("a height picked by hand plays from the same second and keeps the Primary's subtitle track", async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    const subtitle = session.playback.value?.subtitle;
    expect(subtitle?.url).toBe('http://stream/v1/subtitle/en');
    video.currentTime = 754;
    await session.choose(480);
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
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    expect(session.quality.value).toBe('Auto (480p)');
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(300);
  });

  const metadataBeforeItsSeek = (video: FakeVideo) => {
    video.currentTime = 0;
    video.fire('loadedmetadata');
    video.currentTime = 0;
    video.fire('timeupdate');
  };

  test('while Auto switches height, the time holds the resumed position until the new file plays it', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 47;
    video.fire('timeupdate');
    video.fire('waiting');
    video.fire('playing');
    video.fire('waiting');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    expect(session.currentTime.value).toBe(47);
    metadataBeforeItsSeek(video);
    expect(session.currentTime.value).toBe(47);
    video.fire('playing');
    video.currentTime = 48;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(48);
  });

  test('while a height picked by hand opens, the time holds the resumed position until the new file plays it', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 754;
    video.fire('timeupdate');
    await session.choose(480);
    metadataBeforeItsSeek(video);
    expect(session.currentTime.value).toBe(754);
    video.fire('playing');
    video.currentTime = 755;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(755);
  });

  test('a seek before the new height has loaded resumes it at the sought second', async () => {
    const { session, video, saved } = await playing(0, { play: ladder('a') });
    video.currentTime = 754;
    await session.choose(480);
    await session.seekTo(900);
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(900);
    video.currentTime = 0;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(900);
    await session.save();
    expect(saved.at(-1)).toBe(900);
  });

  test('a seek while a height opens moves the position being resumed', async () => {
    const { session, video, saved } = await playing(0, { play: ladder('a') });
    video.currentTime = 754;
    await session.choose(480);
    metadataBeforeItsSeek(video);
    await session.seekTo(900);
    expect(video.currentTime).toBe(900);
    video.currentTime = 0;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(900);
    await session.save();
    expect(saved.at(-1)).toBe(900);
  });

  test('a stall while seeking is not the connection', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.seeking = true;
    video.fire('waiting');
    video.fire('waiting');
    expect(session.quality.value).toBe('Auto (720p)');
    expect(session.playback.value?.url).toBe('http://stream/a/720');
  });

  test('a height picked by hand holds through stalls until the play ends', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    await session.choose(1080);
    video.fire('loadedmetadata');
    video.fire('playing');
    video.fire('waiting');
    video.fire('playing');
    video.fire('waiting');
    expect(session.quality.value).toBe('1080p');
    expect(session.playback.value?.url).toBe('http://stream/a/1080');
  });

  test('a picked height holds when the link renews', async () => {
    const { session, video } = await playing(0, { play: ladder('a') }, { play: ladder('b') });
    await session.choose(1080);
    video.fire('loadedmetadata');
    video.fire('playing');
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/b/1080');
  });

  test("a device on a fast connection whose decoder lacks the Primary's codec gets the 1080p Rung, not 720p", async () => {
    const { session, video, settled } = await playing(0, { play: ladder('a') });
    video.currentTime = 2;
    video.bufferedEnd = 60;
    await vi.advanceTimersByTimeAsync(READ_EVERY_MS);
    expect(session.playback.value?.url).toBe('http://stream/a/1080');
    expect(session.quality.value).toBe('Auto (1080p)');
    expect(settled).toEqual([720, 1080]);
  });

  const read = async (video: FakeVideo, played: number, fetched: number) => {
    video.currentTime += played;
    video.bufferedEnd += fetched;
    await vi.advanceTimersByTimeAsync(READ_EVERY_MS);
  };

  test("Auto steps up once the stream's own reads show the connection carries the next height", async () => {
    const { session, video } = await playingWith({ settledHeight: settledIn([480]) }, 0, { play: ladder('a') });
    await read(video, 2, 2);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    for (let reading = 0; reading < 20 && session.playback.value?.url.endsWith('/480'); reading++) await read(video, 2, 6);
    expect(session.playback.value?.url).toBe('http://stream/a/720');
  });

  test('a seek far ahead on a slow connection is no download, and Auto holds', async () => {
    const { session, video } = await playingWith({ settledHeight: settledIn([480]) }, 0, { play: ladder('a') });
    await read(video, 2, 2);
    video.currentTime = 300;
    video.bufferedEnd = 300;
    for (let reading = 0; reading < 20; reading++) await read(video, 2, 2.5);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
  });

  test('a file that fails before it plays gives way to another height, then to the Primary; with none left, it cannot be played', async () => {
    const { fake } = links({ play: ladder('a', [720, 480]) });
    const session = playerSession(0, fake);
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
    expect(session.quality.value).toBe('Auto');
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.screen.value).toBe('cantPlay');
    expect(session.buffering.value).toBe(false);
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
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/720');
  });

  test('a file that failed before it played is not tried again on the renewed link', async () => {
    const { fake } = links({ play: ladder('a', [720, 480]) }, { play: ladder('b', [720, 480]) });
    const session = playerSession(0, fake);
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    video.fire('loadedmetadata');
    video.fire('playing');
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/b/480');
    expect(session.heights.value.map(({ label }) => label)).toEqual(['480p']);
  });

  test('with only one height to offer, there is no choice to make', async () => {
    const { session } = await playing(0, { play: ladder('a', [720]) });
    expect(session.heights.value.map(({ label }) => label)).toEqual(['720p']);
  });
});

describe('the screen while the Player switches height', () => {
  const openedAt = (video: FakeVideo, seconds: number) => {
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(seconds);
  };

  test('Auto names the height it opens from the switch until the new file plays', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 47;
    video.fire('waiting');
    video.fire('playing');
    video.fire('waiting');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/480');
    expect(session.heightSwitch.value?.to).toBe('480p');
    openedAt(video, 47);
    expect(session.heightSwitch.value?.to).toBe('480p');
    video.fire('playing');
    expect(session.heightSwitch.value?.to).toBeUndefined();
  });

  test('a height picked by hand is named from the pick until the new file plays', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    expect(session.heightSwitch.value?.to).toBeUndefined();
    video.currentTime = 754;
    await session.choose(480);
    expect(session.heightSwitch.value?.to).toBe('480p');
    openedAt(video, 754);
    expect(session.heightSwitch.value?.to).toBe('480p');
    video.fire('playing');
    expect(session.heightSwitch.value?.to).toBeUndefined();
  });

  test('paused before the pick, the new file opens at the second and stays paused once its frame is ready', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 754;
    session.togglePlay();
    await session.choose(480);
    openedAt(video, 754);
    expect(video.paused).toBe(true);
    expect(session.heightSwitch.value?.to).toBe('480p');
    video.fire('seeked');
    expect(session.heightSwitch.value?.to).toBeUndefined();
    expect(session.paused.value).toBe(true);
    expect(session.buffering.value).toBe(false);
    expect(video.paused).toBe(true);
  });

  test('paused during the switch, the new file stays paused once its frame is ready', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 754;
    await session.choose(480);
    expect(video.paused).toBe(true);
    expect(session.paused.value).toBe(false);
    session.togglePlay();
    expect(session.paused.value).toBe(true);
    openedAt(video, 754);
    expect(video.paused).toBe(true);
    video.fire('seeked');
    expect(session.heightSwitch.value?.to).toBeUndefined();
    expect(session.paused.value).toBe(true);
  });

  test('Play during a switch that started paused plays the new file once it opens', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 754;
    session.togglePlay();
    await session.choose(480);
    session.togglePlay();
    openedAt(video, 754);
    expect(video.paused).toBe(false);
    video.fire('seeked');
    expect(session.heightSwitch.value?.to).toBe('480p');
    video.fire('playing');
    expect(session.heightSwitch.value?.to).toBeUndefined();
    expect(session.paused.value).toBe(false);
  });

  test('a seek during the switch keeps it named until the frame at the sought second is ready', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    video.currentTime = 754;
    session.togglePlay();
    await session.choose(480);
    openedAt(video, 754);
    const named = session.heightSwitch.value;
    await session.seekTo(900);
    expect(video.currentTime).toBe(900);
    expect(session.heightSwitch.value).toBe(named);
    video.fire('seeked');
    expect(session.heightSwitch.value?.to).toBeUndefined();
    expect(session.currentTime.value).toBe(900);
  });

  test('a second pick during the switch names the new height', async () => {
    const { session, video } = await playing(0, { play: ladder('a') });
    await session.choose(480);
    await session.choose(1080);
    expect(session.heightSwitch.value?.to).toBe('1080p');
    video.fire('loadedmetadata');
    video.fire('playing');
    expect(session.heightSwitch.value?.to).toBeUndefined();
  });

  test('a new file that fails names the height tried next, and with none left the cannot-play screen replaces it', async () => {
    const { session, video } = await playing(0, { play: ladder('a', [720, 480]) });
    await session.choose(480);
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.heightSwitch.value?.to).toBe('720p');
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
    expect(session.screen.value).toBe('playing');
    expect(session.heightSwitch.value).toEqual({ to: '4K' });
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.screen.value).toBe('cantPlay');
    expect(session.heightSwitch.value).toBeUndefined();
  });

  test('a switch before the first frame played is the loading screen', async () => {
    const { fake } = links({ play: ladder('a') });
    const session = playerSession(0, fake);
    session.attach(new FakeVideo());
    await session.start();
    await session.choose(480);
    expect(session.screen.value).toBe('loading');
    expect(session.heightSwitch.value?.to).toBeUndefined();
  });

  test('a switch holds the frame only once the video has one to hold', () => {
    expect(frameToHold(1)).toBe(false);
    expect(frameToHold(2)).toBe(true);
  });

  test('a switch with no frame held is the loading screen', () => {
    expect(switchScreen({ to: '480p' }, false)).toEqual({ shows: 'loading' });
  });

  test('a held frame names the height, or only says it switches when the file has no height', () => {
    expect(switchScreen({ to: '480p' }, true)).toEqual({ shows: 'heldFrame', line: 'Switching to 480p…' });
    expect(switchScreen({ to: undefined }, true)).toEqual({ shows: 'heldFrame', line: 'Switching…' });
  });
});

describe('the audio and subtitles a play starts with, and the track menu', () => {
  const audioTrack = (language: PlayAudio['language'], fields: Partial<PlayAudio> = {}): PlayAudio => ({
    remuxUrl: `/v1/file/${language}`,
    language,
    channels: 6,
    default: false,
    inPlainFile: false,
    ...fields,
  });
  const ENGLISH_AUDIO = audioTrack('en', { default: true, inPlainFile: true });
  const JAPANESE_AUDIO = audioTrack('ja');
  const GERMAN_SUBTITLE: PlaySubtitle = { ...ENGLISH, url: '/v1/subtitle/de', label: 'German', language: 'de', default: false };
  const JAPANESE_FIRST: ViewerPreferences = { audioLanguages: ['ja'], subtitleLanguages: ['en'], showSubtitles: 'whenAudioUnlisted' };

  const tracked = (link: string, preferences: ViewerPreferences = noPreferences(), audio = [ENGLISH_AUDIO, JAPANESE_AUDIO], rungs: number[] = []): PlayDto => ({
    ...ladder(link, rungs),
    audio,
    subtitles: [ENGLISH, GERMAN_SUBTITLE],
    preferences,
  });
  const primaryHere = () => true;

  test("a play starts with the Viewer's preferred audio and subtitles; audio the plain file doesn't play comes as a remux from the start", async () => {
    const { session, remuxStart } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST) });
    expect(session.picks.value).toEqual({ audio: 1, subtitle: 0 });
    expect(remuxStart).toHaveBeenCalledWith('http://stream/v1/file/ja?t=0.000', expect.any(AbortSignal));
    expect(session.playback.value).toMatchObject({ url: 'http://stream/v1/file/ja?t=0.000', subtitle: { url: 'http://stream/v1/subtitle/en' } });
  });

  test('with no preferences the plain file plays as it is, with its own audio and no subtitles', async () => {
    const { session, remuxStart } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a') });
    expect(session.picks.value).toEqual({ audio: 0, subtitle: null });
    expect(session.playback.value).toEqual({ url: 'http://stream/a/primary', durationSeconds: 3600 });
    expect(remuxStart).not.toHaveBeenCalled();
  });

  test("another audio track plays from where the play was, and the clock runs from the remux's start", async () => {
    const { session, video, saved } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a') });
    video.currentTime = 754;
    await session.pickAudio(1);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/ja?t=754.000');
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(0);
    video.fire('playing');
    video.currentTime = 12;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(762);
    await session.save();
    expect(saved.at(-1)).toBe(762);
  });

  test('a seek in a remux opens it again at the new second; the plain track plays the plain file again at the same second', async () => {
    const { session, video } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST) });
    await session.seekTo(1200);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/ja?t=1200.000');
    expect(session.currentTime.value).toBe(1200);
    video.fire('loadedmetadata');
    video.fire('playing');
    video.currentTime = 3;
    await session.pickAudio(0);
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(1203);
  });

  test('a seek in a remux while its height opens keeps the height named and the time at the sought second until the file there plays', async () => {
    const starts: ((seconds: number) => void)[] = [];
    const remuxStart = (url: string) => (url.endsWith('t=0.000') ? Promise.resolve(0) : new Promise<number>((found) => starts.push(found)));
    const { session, video } = await playingWith({ decodes: primaryHere, remuxStart }, 0, { play: tracked('a', JAPANESE_FIRST, undefined, [720]) });
    expect(session.playback.value?.url).toBe('http://stream/a/720');
    video.currentTime = 30;
    const chosen = session.choose(2160);
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toHaveLength(1);
    starts[0]!(30);
    await chosen;
    expect(session.playback.value?.url).toBe('http://stream/v1/file/ja?t=30.000');
    video.fire('loadedmetadata');
    const sought = session.seekTo(1200);
    video.fire('playing');
    video.currentTime = 2;
    video.fire('timeupdate');
    expect(session.heightSwitch.value?.to).toBe('4K');
    expect(session.currentTime.value).toBe(1200);
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toHaveLength(2);
    starts[1]!(1200);
    await sought;
    expect(session.playback.value?.url).toBe('http://stream/v1/file/ja?t=1200.000');
    video.fire('loadedmetadata');
    video.fire('playing');
    expect(session.heightSwitch.value?.to).toBeUndefined();
  });

  test("a remux whose start can't be found falls back to the plain file's audio", async () => {
    const broken = audioTrack('ja', { remuxUrl: '/v1/file/broken' });
    const { session } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST, [ENGLISH_AUDIO, broken]) });
    expect(session.picks.value.audio).toBe(0);
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
  });

  test('where the browser switches audio itself (Safari), the plain file plays and the picked track is the one heard', async () => {
    const { fake } = links({ play: tracked('a', JAPANESE_FIRST) });
    const session = playerSession(0, { ...fake, decodes: primaryHere, switchesAudioInPlace: true });
    const video = Object.assign(new FakeVideo(), { audioTracks: [{ enabled: true }, { enabled: false }] });
    session.attach(video);
    await session.start();
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
    video.fire('loadedmetadata');
    expect(video.audioTracks.map(({ enabled }) => enabled)).toEqual([false, true]);
    await session.pickAudio(0);
    expect(video.audioTracks.map(({ enabled }) => enabled)).toEqual([true, false]);
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
  });

  test('subtitles switch to another track or off without reloading the picture', async () => {
    const { session } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a') });
    const url = session.playback.value?.url;
    session.pickSubtitle(1);
    expect(session.playback.value).toMatchObject({ url, subtitle: { url: 'http://stream/v1/subtitle/de' } });
    session.pickSubtitle(null);
    expect(session.playback.value).toEqual({ url, durationSeconds: 3600 });
  });

  test("a Rung has the first audio track only, so the menu offers audio on the Primary alone, and the file's subtitles everywhere", async () => {
    const { session } = await playing(0, { play: tracked('a', noPreferences(), [ENGLISH_AUDIO, JAPANESE_AUDIO], [720]) });
    expect(session.playback.value?.url).toBe('http://stream/a/720');
    expect(session.audioChoices.value).toEqual([]);
    expect(session.tracks.value.subtitles).toHaveLength(2);
    await session.pickAudio(1);
    expect(session.playback.value?.url).toBe('http://stream/a/720');
  });

  test('the picks hold through a renewed link', async () => {
    const { session, video } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a') }, { play: tracked('b') });
    session.pickSubtitle(1);
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/b/primary');
    expect(session.picks.value).toEqual({ audio: 0, subtitle: 1 });
  });

  test('the languages picked in the menu hold for the episodes that play on, over the Viewer’s own', async () => {
    const first = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST) });
    await first.session.pickAudio(0);
    first.session.pickSubtitle(1);
    const next = await playingOn(first.session.playOn(), { decodes: primaryHere }, 0, { play: tracked('b', JAPANESE_FIRST) });
    expect(next.session.picks.value).toEqual({ audio: 0, subtitle: 1 });
    const after = await playingOn(next.session.playOn(), { decodes: primaryHere }, 0, { play: tracked('c', JAPANESE_FIRST) });
    expect(after.session.picks.value).toEqual({ audio: 0, subtitle: 1 });
  });

  test('an episode without the picked language plays on from the Viewer’s languages', async () => {
    const first = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST) });
    first.session.pickSubtitle(1);
    const englishOnly = { ...tracked('b', JAPANESE_FIRST), subtitles: [ENGLISH] };
    const next = await playingOn(first.session.playOn(), { decodes: primaryHere }, 0, { play: englishOnly });
    expect(next.session.picks.value).toEqual({ audio: 1, subtitle: 0 });
  });

  test('subtitles turned off stay off for the episodes that play on', async () => {
    const first = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', ENGLISH_SUBTITLES) });
    expect(first.session.picks.value.subtitle).toBe(0);
    first.session.pickSubtitle(null);
    const next = await playingOn(first.session.playOn(), { decodes: primaryHere }, 0, { play: tracked('b', ENGLISH_SUBTITLES) });
    expect(next.session.picks.value.subtitle).toBeNull();
  });

  test("an audio pick whose remux start can't be found is held as the plain file's language for the episodes that play on", async () => {
    const broken = audioTrack('ja', { remuxUrl: '/v1/file/broken' });
    const first = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', noPreferences(), [ENGLISH_AUDIO, broken]) });
    first.session.pickSubtitle(1);
    await first.session.pickAudio(1);
    expect(first.session.picks.value.audio).toBe(0);
    expect(first.session.playOn().held).toEqual({ audio: 'en', subtitle: 'de' });
    const next = await playingOn(first.session.playOn(), { decodes: primaryHere }, 0, { play: tracked('b', JAPANESE_FIRST) });
    expect(next.session.picks.value.audio).toBe(0);
    expect(next.remuxStart).not.toHaveBeenCalled();
  });

  test('a remux the busy stream service turned away is opened again after its wait, and the file is not counted as failed', async () => {
    const { session, video } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST) });
    await session.seekTo(1200);
    const remux = session.playback.value;
    const heights = session.heights.value;
    video.fire('error');
    await vi.advanceTimersByTimeAsync(BUSY_WAIT_MS - 1);
    expect(video.loads).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(video.loads).toBe(1);
    expect(session.playback.value).toBe(remux);
    expect(session.currentTime.value).toBe(1200);
    video.fire('loadedmetadata');
    video.fire('playing');
    expect(session.screen.value).toBe('playing');
    expect(session.heights.value).toEqual(heights);
  });

  test('a remux that keeps failing before it plays gives way to the plain file at the same second, still not counted as failed', async () => {
    const { session, video } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST) });
    await session.seekTo(1200);
    for (let reopen = 0; reopen < BUSY_TRIES; reopen++) {
      video.fire('error');
      await vi.advanceTimersByTimeAsync(BUSY_WAIT_MS);
    }
    expect(video.loads).toBe(BUSY_TRIES);
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/a/primary');
    expect(session.screen.value).toBe('playing');
    expect(session.picks.value.audio).toBe(0);
    video.currentTime = 0;
    video.fire('loadedmetadata');
    expect(video.currentTime).toBe(1200);
  });

  test('a seek in a remux holds the shown time while the new start is found, and a later seek drops the earlier one', async () => {
    const starts: { url: string; signal: AbortSignal; found: (start: number) => void }[] = [];
    const remuxStart = (url: string, signal: AbortSignal) => new Promise<number | undefined>((found) => starts.push({ url, signal, found }));
    const { fake } = links({ play: tracked('a', JAPANESE_FIRST) });
    const session = playerSession(0, { ...fake, decodes: primaryHere, remuxStart });
    const video = new FakeVideo();
    session.attach(video);
    const started = session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toHaveLength(1);
    starts[0]!.found(0);
    await started;
    video.fire('loadedmetadata');
    video.fire('playing');
    video.currentTime = 20;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(20);

    const dropped = session.seekTo(1200);
    const kept = session.seekTo(1500);
    video.currentTime = 21;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(1500);
    expect(starts.map(({ signal }) => signal.aborted)).toEqual([false, true, false]);
    starts[1]!.found(1200);
    starts[2]!.found(1500);
    await Promise.all([dropped, kept]);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/ja?t=1500.000');
  });

  test('a remux that shows its frame while a later seek finds its own start does not land that seek', async () => {
    const starts: ((seconds: number) => void)[] = [];
    const remuxStart = (url: string) => (url.endsWith('t=0.000') ? Promise.resolve(0) : new Promise<number>((found) => starts.push(found)));
    const { session, video } = await playingWith({ decodes: primaryHere, remuxStart }, 0, { play: tracked('a', JAPANESE_FIRST) });
    const earlier = session.seekTo(1200);
    starts[0]!(1200);
    await earlier;
    video.fire('loadedmetadata');

    const later = session.seekTo(1210);
    video.fire('seeked');
    video.fire('playing');
    expect([session.seekLanding.value, session.buffering.value]).toEqual([true, true]);

    starts[1]!(1210);
    await later;
    video.fire('loadedmetadata');
    video.fire('waiting');
    expect(session.seekLanding.value).toBe(true);
    video.fire('seeked');
    video.fire('playing');
    expect(session.seekLanding.value).toBe(false);
  });

  test('a seek back to the start of the remux already playing opens it again and lands', async () => {
    const { session, video } = await playingWith({ decodes: primaryHere }, 0, { play: tracked('a', JAPANESE_FIRST) });
    video.currentTime = 4;
    video.fire('timeupdate');
    await session.seekTo(-6);
    expect([video.loads, session.seekLanding.value]).toEqual([1, true]);
    video.fire('loadedmetadata');
    video.fire('seeked');
    video.fire('playing');
    expect([video.currentTime, session.seekLanding.value]).toEqual([0, false]);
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
    await vi.advanceTimersByTimeAsync(0);
    expect(session.screen.value).toBe('preparing');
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
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/b');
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
    video.currentTime = 0;
    video.fire('timeupdate');
    expect(session.currentTime.value).toBe(300);
  });

  test('a stall once the link nears its expiry renews it at once, at the same time, as an expired link only stalls in Safari', async () => {
    const { session, video } = await playing(0, { play: dto('/v1/file/a') }, { play: dto('/v1/file/b') });
    vi.setSystemTime(Date.now() + LINKS_EXPIRE_IN_MS - RENEW_BEFORE_EXPIRY_MS);
    video.currentTime = 300;
    video.fire('waiting');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/b');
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
    await vi.advanceTimersByTimeAsync(1);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/b');
  });

  test('pausing during a stall stops the drop timer', async () => {
    const { session, video } = await playing(0, { play: dto('/v1/file/a') });
    video.fire('waiting');
    video.pause();
    vi.advanceTimersByTime(DROPPED_AFTER_MS * 2);
    expect(session.screen.value).toBe('playing');
    expect(session.buffering.value).toBe(false);
  });

  test('the episode that plays on keeps the picked height', async () => {
    const first = await playing(0, { play: ladder('a') });
    await first.session.choose(480);
    const next = await playingOn(first.session.playOn(), {}, 0, { play: ladder('b') });
    expect(next.session.playback.value?.url).toBe('http://stream/b/480');
    expect(next.session.quality.value).toBe('480p');
  });

  test('a stopped play lets go of a remux start it was still finding', async () => {
    const signals: AbortSignal[] = [];
    const { fake, saved } = links({
      play: { ...dto('/a'), audio: [{ remuxUrl: '/v1/file/ja', language: 'ja', channels: 2, default: true, inPlainFile: false }] },
    });
    const session = playerSession(0, { ...fake, remuxStart: (_url, signal) => new Promise(() => signals.push(signal)) });
    const video = new FakeVideo();
    session.attach(video);
    void session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(1);
    session.stop();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(saved).toEqual([]);
  });

  test('a failed save is dropped, and playing goes on', async () => {
    const { fake } = links({ play: dto('/v1/file/a') });
    const session = playerSession(0, { ...fake, savePosition: () => Promise.reject(new Error('offline')) });
    const video = new FakeVideo();
    session.attach(video);
    await session.start();
    video.fire('playing');
    await expect(session.save()).resolves.toBeUndefined();
  });

  const MARKERS: Markers = {
    intro: { startSeconds: 60, endSeconds: 150, source: 'fingerprint' },
    credits: { startSeconds: 3000, endSeconds: 3500, source: 'chapters' },
  };

  test('the position is saved the moment playback reaches the credits, once per visit', async () => {
    const { video, saved } = await playing(0, { play: { ...dto('/v1/file/a'), markers: MARKERS } });
    const playTo = (seconds: number) => {
      video.currentTime = seconds;
      video.fire('timeupdate');
    };
    playTo(2999.9);
    expect(saved).toEqual([]);
    playTo(3000.1);
    playTo(3000.4);
    expect(saved).toEqual([3000.1]);
  });

  test('a play finished early ends like one that ran out: paused, saved at its end and watched', async () => {
    const savedPositions: number[] = [];
    const savePosition = (seconds: number) => {
      savedPositions.push(seconds);
      return Promise.resolve<WatchResult>({ watched: seconds >= 3000, resumeSeconds: null });
    };
    const { session, video } = await playingWith({ savePosition }, 3010, { play: { ...dto('/v1/file/a'), markers: MARKERS } });
    await session.finish();
    expect(session.screen.value).toBe('ended');
    expect(session.endedWatched.value).toBe(true);
    expect(video.paused).toBe(true);
    session.stop();
    expect(new Set(savedPositions)).toEqual(new Set([3600]));
  });

  test('a page closed before the save at the end was answered saves the end again, in a way that outlives the page', async () => {
    const outlivesPage: number[] = [];
    const { session, video } = await playingWith(
      {
        savePosition: () => new Promise<never>(() => undefined),
        savePositionAsPageCloses: (seconds) => {
          outlivesPage.push(seconds);
          return Promise.resolve({ watched: true, resumeSeconds: null });
        },
      },
      3599,
      { play: dto('/v1/file/a') },
    );
    video.fire('ended');
    void session.saveAsPageCloses();
    expect(outlivesPage).toEqual([3600]);
  });

  test('a link that was still renewing does not bring a finished play back', async () => {
    const answers: ((result: PlayResult) => void)[] = [];
    const play = () => new Promise<PlayResult>((answer) => answers.push(answer));
    const { fake } = links();
    const session = playerSession(0, { ...fake, play });
    const video = new FakeVideo();
    session.attach(video);
    const started = session.start();
    answers[0]!({ play: dto('/v1/file/a') });
    await started;
    video.fire('loadedmetadata');
    video.fire('playing');
    video.fire('error');
    await session.finish();
    answers[1]!({ play: dto('/v1/file/b') });
    await vi.advanceTimersByTimeAsync(0);
    video.fire('loadedmetadata');
    video.fire('playing');
    expect(session.screen.value).toBe('ended');
    expect(video.paused).toBe(true);
  });

  test('a renewed link brings no new intro or credits, and a replaced file takes the old ones away', async () => {
    const found = { ...dto('/v1/file/a'), markers: MARKERS };
    const replaced: PlayDto = { ...found, sources: [{ fileId: 'upgrade', url: '/v1/file/c', format: null }] };
    const unmarked = await playing(0, { play: dto('/v1/file/a') }, { play: found });
    const marked = await playing(0, { play: found }, { play: dto('/v1/file/a') }, { play: replaced });
    const renew = async ({ video }: typeof marked) => {
      video.fire('error');
      await vi.advanceTimersByTimeAsync(0);
      video.fire('loadedmetadata');
      video.fire('playing');
    };
    await renew(unmarked);
    expect(unmarked.session.markers.value).toEqual({});
    await renew(marked);
    expect(marked.session.markers.value).toEqual(MARKERS);
    await renew(marked);
    expect(marked.session.markers.value).toEqual({});
  });

  test('the end, the drop and the refusals cover the picture; loading and playing do not', () => {
    const screens: PlayerScreen[] = ['loading', 'playing', 'dropped', 'cantPlay', 'notSetUp', 'preparing', 'ended'];
    expect(screens.map(isOverlay)).toEqual([false, false, true, true, true, true, true]);
  });
});
