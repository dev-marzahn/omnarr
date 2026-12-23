import {
  type Markers,
  noPreferences,
  type OfflineAudio,
  type PlayAudio,
  type PlayDto,
  type PlayResult,
  type PlaySourceFormat,
  type ViewerPreferences,
  type WatchResult,
} from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import type { OfflinePlayback } from '../lib/offline/downloads';
import { DROPPED_AFTER_MS, SAVE_EVERY_MS } from '../lib/player';
import { READ_EVERY_MS, STEP_UP_AFTER_MS } from '../lib/playerAuto';
import { ANSWERS_WITHIN_MS, copySession, type CopyServer } from '../lib/playerCopy';
import type { PlayOn, SavePosition } from '../lib/playerSession';
import { skipAt } from '../lib/skip';
import { streamFileUrl } from '../lib/urls';
import { FakeVideo } from './fakePlayer';

const h264 = (heightClass: number): PlaySourceFormat => ({
  container: 'mp4',
  heightClass,
  bitRateKbps: heightClass * 3,
  video: { codec: 'h264', bitDepth: 8, hdr: 'sdr' },
});

const track = (language: OfflineAudio['language'], inPlainFile = false): OfflineAudio => ({ language, channels: 2, default: inPlainFile, inPlainFile });
const remuxed = (audio: OfflineAudio): PlayAudio => ({ ...audio, remuxUrl: `/v1/file/${audio.language}` });
const ENGLISH = track('en', true);
const JAPANESE = track('ja');

const subtitle = (url: string, language: 'en' | 'de') => ({ url, label: language, language, default: false, forced: false, hearingImpaired: false });

const ENGLISH_SUBTITLES: ViewerPreferences = { ...noPreferences(), subtitleLanguages: ['en'], showSubtitles: 'always' };

const MARKERS = {
  intro: { startSeconds: 60, endSeconds: 150, source: 'fingerprint' },
  credits: { startSeconds: 3000, endSeconds: 3500, source: 'chapters' },
} satisfies Markers;

const streamed = (fields: Partial<PlayDto> = {}): PlayResult => ({
  play: {
    sources: [1080, 720].map((height) => ({ fileId: `file-${height}`, url: `/v1/file/${height}`, format: h264(height) })),
    rungDue: false,
    subtitles: [subtitle('/v1/subtitle/de', 'de'), subtitle('/v1/subtitle/en', 'en')],
    audio: [remuxed(ENGLISH)],
    preferences: noPreferences(),
    linksExpireInMs: 6 * 60 * 60 * 1000,
    durationSeconds: 3600,
    markers: {},
    resumeSeconds: null,
    watched: false,
    ...fields,
  },
});

let copies = 0;
function copyOnPhone(fields: Partial<OfflinePlayback> = {}) {
  copies += 1;
  return {
    source: { fileId: 'file-720', url: `blob:http://omnarr/video-${copies}`, format: h264(720) },
    subtitles: [subtitle('blob:http://omnarr/en', 'en')],
    audio: [ENGLISH],
    preferences: ENGLISH_SUBTITLES,
    durationSeconds: 3600,
    markers: {},
    release: vi.fn(),
    ...fields,
  };
}

const never = () => new Promise<never>(() => undefined);

type Opens = () => Promise<OfflinePlayback | undefined>;

type PlayerOptions = Partial<CopyServer> & { startAt?: number; playOn?: PlayOn };

function openPlayer(openCopy: Opens, { startAt = 0, playOn, ...overrides }: PlayerOptions = {}) {
  const saved: number[] = [];
  const settled: number[] = [];
  const play = vi.fn(() => Promise.resolve(streamed()));
  const remuxStart = vi.fn(() => Promise.resolve(0));
  const savePosition: SavePosition = (seconds) => {
    saved.push(seconds);
    return Promise.resolve({ watched: seconds > 3400, resumeSeconds: null });
  };
  const server: CopyServer = {
    play,
    savePosition,
    savePositionAsPageCloses: savePosition,
    streamUrl: (url) => streamFileUrl(url, 'http://stream'),
    decodes: (format) => format?.video.codec === 'h264',
    settledHeight: { get: () => settled.at(-1), set: (height) => settled.push(height) > 0 },
    remuxStart,
    switchesAudioInPlace: false,
    reachable: () => true,
    preferences: () => Promise.resolve(ENGLISH_SUBTITLES),
    ...overrides,
  };
  const session = copySession(startAt, server, openCopy, playOn);
  const video = new FakeVideo();
  session.attach(video);
  const showsFirstFrame = () => {
    video.fire('loadedmetadata');
    video.fire('playing');
  };
  return { session, video, showsFirstFrame, play, saved, settled, remuxStart };
}

async function playing(openCopy: Opens, options: PlayerOptions = {}) {
  const player = openPlayer(openCopy, options);
  await player.session.start();
  player.showsFirstFrame();
  return player;
}

const opensOnce = (copy: OfflinePlayback): Opens => vi.fn<Opens>().mockResolvedValueOnce(copy).mockResolvedValue(undefined);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a title on this phone', () => {
  test('resumes, seeks and shows its subtitles from the phone, and offers no other height', async () => {
    const copy = copyOnPhone();
    const { session, video, remuxStart } = await playing(() => Promise.resolve(copy), { startAt: 754 });
    expect(session.playback.value).toMatchObject({ url: copy.source.url, subtitle: { url: 'blob:http://omnarr/en' } });
    expect(video.currentTime).toBe(754);
    await session.seekTo(1800);
    expect(video.currentTime).toBe(1800);
    expect(session.playback.value?.url).toBe(copy.source.url);
    expect(session.heights.value.map(({ label }) => label)).toEqual(['720p']);
    expect(remuxStart).not.toHaveBeenCalled();
  });

  test('plays when the server has no file for it anymore', async () => {
    const copy = copyOnPhone();
    const { session } = await playing(() => Promise.resolve(copy), { play: () => Promise.resolve({ error: 'notPlayable' }) });
    expect(session.screen.value).toBe('playing');
    expect(session.playback.value?.url).toBe(copy.source.url);
  });

  test('counts as played on the server, which hears of its position and its end', async () => {
    const { session, video, play, saved } = await playing(() => Promise.resolve(copyOnPhone()));
    expect(play).toHaveBeenCalledOnce();
    video.currentTime = 12;
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    expect(saved).toEqual([12]);
    video.fire('ended');
    await vi.advanceTimersByTimeAsync(0);
    expect(saved.at(-1)).toBe(3600);
    expect(session.endedWatched.value).toBe(true);
  });

  test('ends as watched with the stream service unreachable, and saves and asks for nothing after that', async () => {
    const remuxStart = vi.fn(() => Promise.resolve(undefined));
    const { session, video, play, saved } = await playing(() => Promise.resolve(copyOnPhone()), { remuxStart });
    video.currentTime = 3590;
    video.fire('waiting');
    video.fire('ended');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.screen.value).toBe('ended');
    expect(session.endedWatched.value).toBe(true);
    const savedByTheEnd = [...saved];
    expect(new Set(savedByTheEnd)).toEqual(new Set([3600]));
    video.fire('error');
    await vi.advanceTimersByTimeAsync(2 * DROPPED_AFTER_MS);
    expect(session.screen.value).toBe('ended');
    expect(saved).toEqual(savedByTheEnd);
    expect(play).toHaveBeenCalledOnce();
    expect(remuxStart).not.toHaveBeenCalled();
  });

  test.each([
    ['of its own file', MARKERS, {}, ['Skip intro', 'Skip credits']],
    ['of no file, though the server knows some', {}, MARKERS, [undefined, undefined]],
  ])('skips the intro and credits %s', async (_case, ofCopy, ofServer, labels) => {
    const { session, video } = await playing(() => Promise.resolve(copyOnPhone({ markers: ofCopy })), {
      play: () => Promise.resolve(streamed({ markers: ofServer })),
    });
    const offered = [MARKERS.intro.startSeconds, MARKERS.credits.startSeconds].map((seconds) => {
      video.currentTime = seconds;
      video.fire('timeupdate');
      return skipAt(session.markers.value, session.reachedTime.value)?.label;
    });
    expect(offered).toEqual(labels);
    expect(session.screen.value).toBe('playing');
  });

  test('leaves the height that streaming starts at as it was', async () => {
    const { settled } = await playing(() => Promise.resolve(copyOnPhone()));
    expect(settled).toEqual([]);
  });

  test('offers the audio inside the file only where the phone switches it', async () => {
    const opens = () => Promise.resolve(copyOnPhone({ audio: [JAPANESE, ENGLISH] }));
    const { session: fixed } = await playing(opens);
    expect(fixed.audioChoices.value).toEqual([]);
    const { session: switching } = await playing(opens, { switchesAudioInPlace: true });
    expect(switching.audioChoices.value).toMatchObject([JAPANESE, ENGLISH]);
    const { url } = switching.playback.value!;
    await switching.pickAudio(0);
    expect(switching.picks.value.audio).toBe(0);
    expect(switching.playback.value?.url).toBe(url);
  });

  test('follows the languages the Viewer has now, and the stored ones when the server gives none', async () => {
    const copy = copyOnPhone({ subtitles: [subtitle('blob:http://omnarr/en', 'en'), subtitle('blob:http://omnarr/de', 'de')] });
    const changed: ViewerPreferences = { ...ENGLISH_SUBTITLES, subtitleLanguages: ['de'] };
    const { session: online } = await playing(() => Promise.resolve(copy), { preferences: () => Promise.resolve(changed) });
    expect(online.playback.value?.subtitle?.language).toBe('de');
    const { session: failing } = await playing(() => Promise.resolve(copy), { preferences: () => Promise.reject(new Error('no answer')) });
    expect(failing.playback.value?.subtitle?.language).toBe('en');
  });

  test('sends each position at once, so the last one before leaving is not lost', async () => {
    const sent: number[] = [];
    const savePosition = (seconds: number) => {
      sent.push(seconds);
      return never();
    };
    const { session, video } = await playing(() => Promise.resolve(copyOnPhone()), { savePosition });
    for (const at of [10, 20]) {
      video.currentTime = at;
      void session.save();
    }
    expect(sent).toEqual([10, 20]);
  });

  test('leaves a height the Viewer picked for the next title that streams', async () => {
    const { session } = await playing(() => Promise.resolve(copyOnPhone()), { playOn: { choice: 1080, held: {} } });
    expect(session.playback.value?.url).toMatch(/^blob:/);
    expect(session.quality.value).toBe('Auto (720p)');
    const { session: next } = await playing(() => Promise.resolve(undefined), { playOn: session.playOn() });
    expect(next.playback.value?.url).toBe('http://stream/v1/file/1080');
  });

  test('of unknown height plays as Auto, whatever height the Viewer picked', async () => {
    const copy = copyOnPhone();
    const unread = { ...copy, source: { ...copy.source, format: null } };
    const { session } = await playing(() => Promise.resolve(unread), { playOn: { choice: 1080, held: {} } });
    expect(session.playback.value?.url).toBe(copy.source.url);
    expect(session.quality.value).toBe('Auto');
    expect(session.playOn().choice).toBe(1080);
  });

  test('lets go of the file when the Viewer leaves, also of one that opens after', async () => {
    const copy = copyOnPhone();
    const { session } = await playing(() => Promise.resolve(copy));
    expect(copy.release).not.toHaveBeenCalled();
    session.stop();
    expect(copy.release).toHaveBeenCalledOnce();

    const late = copyOnPhone();
    const { session: left } = openPlayer(() => Promise.resolve(late));
    const starting = left.start();
    left.stop();
    await starting;
    expect(late.release).toHaveBeenCalledOnce();
  });
});

describe('without a connection to the server', () => {
  test('the title still starts from the phone, however slowly it opens', async () => {
    const copy = copyOnPhone();
    const slow = () => new Promise<OfflinePlayback>((resolve) => setTimeout(() => resolve(copy), 3 * ANSWERS_WITHIN_MS));
    const { session } = openPlayer(slow, { play: never, preferences: never, reachable: () => false });
    void session.start();
    await vi.advanceTimersByTimeAsync(3 * ANSWERS_WITHIN_MS);
    expect(session.playback.value?.url).toBe(copy.source.url);
  });

  function savesUnanswered() {
    const sent: { seconds: number; answer: () => void }[] = [];
    const savePosition = (seconds: number) =>
      new Promise<WatchResult>((resolve) => sent.push({ seconds, answer: () => resolve({ watched: false, resumeSeconds: seconds }) }));
    return { sent, savePosition };
  }

  test('one position is on its way, the newest follows, and the end still shows', async () => {
    const { sent, savePosition } = savesUnanswered();
    const { session, video } = await playing(() => Promise.resolve(copyOnPhone()), { savePosition, reachable: () => false });
    for (const at of [10, 20, 30]) {
      video.currentTime = at;
      await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    }
    video.fire('ended');
    await vi.advanceTimersByTimeAsync(ANSWERS_WITHIN_MS);
    expect(session.screen.value).toBe('ended');
    expect(sent.map(({ seconds }) => seconds)).toEqual([10]);
    sent[0]!.answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map(({ seconds }) => seconds)).toEqual([10, 3600]);
  });

  test('a position held back never follows a newer one sent once the server is back', async () => {
    const { sent, savePosition } = savesUnanswered();
    let connected = false;
    const { video } = await playing(() => Promise.resolve(copyOnPhone()), { savePosition, reachable: () => connected });
    for (const at of [10, 20, 30]) {
      connected = at === 30;
      video.currentTime = at;
      await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    }
    for (const { answer } of sent) answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map(({ seconds }) => seconds)).toEqual([10, 30]);
  });
});

describe('a stored file that no longer plays', () => {
  test('the phone deleted before the play: it streams', async () => {
    const { session } = await playing(() => Promise.resolve(undefined));
    expect(session.playback.value?.url).toBe('http://stream/v1/file/720');
    expect(session.heights.value).toHaveLength(2);
  });

  test('the phone deleted during the play: it streams from the same second, with the same subtitle picked', async () => {
    const copy = copyOnPhone();
    const { session, video } = await playing(opensOnce(copy), { play: () => Promise.resolve(streamed({ preferences: copy.preferences })) });
    video.currentTime = 900;
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    video.fire('loadedmetadata');
    expect(session.playback.value).toMatchObject({ url: 'http://stream/v1/file/720', subtitle: { language: 'en' } });
    expect(video.currentTime).toBe(900);
    expect(copy.release).toHaveBeenCalledOnce();
  });

  test("fails during the play: the stream brings the server's intro and credits", async () => {
    const { session, video, showsFirstFrame } = await playing(opensOnce(copyOnPhone()), { play: () => Promise.resolve(streamed({ markers: MARKERS })) });
    video.currentTime = MARKERS.intro.startSeconds;
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    showsFirstFrame();
    expect(session.playback.value?.url).toBe('http://stream/v1/file/720');
    expect(skipAt(session.markers.value, session.reachedTime.value)?.label).toBe('Skip intro');
    expect(session.markers.value).toEqual(MARKERS);
  });

  test("its speed says nothing about the connection: a slow one stays at 720p, and streaming's start height stays", async () => {
    const { session, video, showsFirstFrame, settled } = await playing(opensOnce(copyOnPhone()));
    video.bufferedEnd = 3600;
    await vi.advanceTimersByTimeAsync(READ_EVERY_MS);
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    video.bufferedEnd = 0;
    showsFirstFrame();
    for (let elapsed = 0; elapsed < 2 * STEP_UP_AFTER_MS; elapsed += READ_EVERY_MS) {
      video.currentTime += READ_EVERY_MS / 1000;
      video.bufferedEnd = video.currentTime + 1;
      await vi.advanceTimersByTimeAsync(READ_EVERY_MS);
    }
    expect(session.playback.value?.url).toBe('http://stream/v1/file/720');
    expect(new Set(settled)).toEqual(new Set([720]));
  });

  test('fails during the play: the height the Viewer picked streams', async () => {
    const { session, video } = await playing(opensOnce(copyOnPhone()), { playOn: { choice: 1080, held: {} } });
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/1080');
    expect(session.quality.value).toBe('1080p');
  });

  test('fails before its first frame: it streams, the same file on the server included', async () => {
    const opened: ReturnType<typeof copyOnPhone>[] = [];
    const { session, video } = openPlayer(() => {
      const copy = copyOnPhone();
      opened.push(copy);
      return Promise.resolve(copy);
    });
    await session.start();
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/720');
    for (const { release } of opened) expect(release).toHaveBeenCalledOnce();
  });
});

describe('a phone whose storage', () => {
  test('fails: the title streams at once', async () => {
    const { session, play } = await playing(() => Promise.reject(new Error('no storage')));
    expect(session.playback.value?.url).toBe('http://stream/v1/file/720');
    expect(play).toHaveBeenCalledOnce();
  });

  test('does not answer: the title streams, and a file that opens after that is let go', async () => {
    const late = copyOnPhone();
    let answer = (_copy: OfflinePlayback) => {};
    const { session } = openPlayer(() => new Promise((resolve) => (answer = resolve)));
    void session.start();
    await vi.advanceTimersByTimeAsync(ANSWERS_WITHIN_MS);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/720');
    answer(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.release).toHaveBeenCalledOnce();
    expect(session.playback.value?.url).toBe('http://stream/v1/file/720');
  });

  test('did not answer once is not waited for again: a cut-off stream carries on at once', async () => {
    const { session, video, play, showsFirstFrame } = openPlayer(never);
    void session.start();
    await vi.advanceTimersByTimeAsync(ANSWERS_WITHIN_MS);
    showsFirstFrame();
    play.mockResolvedValueOnce(streamed({ sources: [{ fileId: 'file-720', url: '/v1/file/renewed', format: h264(720) }] }));
    video.fire('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.playback.value?.url).toBe('http://stream/v1/file/renewed');
  });
});
