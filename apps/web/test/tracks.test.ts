import { noPreferences, type SubtitleStream, type ViewerPreferences } from '@omnarr/contracts';
import { describe, expect, expectTypeOf, test } from 'vite-plus/test';

import { pickTracks, type AudioChoice, type SubtitleChoice } from '../lib/tracks';

type Audio = AudioChoice & { name: string };
type Subtitle = SubtitleChoice & { name: string };

const audio = (name: string, fields: Partial<AudioChoice> = {}): Audio => ({ name, default: false, ...fields });
const subtitle = (name: string, fields: Partial<SubtitleChoice> = {}): Subtitle => ({
  name,
  default: false,
  forced: false,
  hearingImpaired: false,
  format: 'text',
  ...fields,
});

const prefer = (fields: Partial<ViewerPreferences>): ViewerPreferences => ({ ...noPreferences(), ...fields });

const picked = (tracks: { audio: Audio[]; subtitles: Subtitle[] }, preferences: ViewerPreferences) => {
  const { audio: a, subtitle: s } = pickTracks(tracks, preferences);
  return { audio: a?.name ?? null, subtitle: s?.name ?? null };
};

const ANIME = {
  audio: [
    audio('ja', { language: 'ja', default: true }),
    audio('en', { language: 'en' }),
    audio('en commentary', { language: 'en', title: 'Director commentary' }),
  ],
  subtitles: [
    subtitle('en sdh', { language: 'en', hearingImpaired: true }),
    subtitle('en', { language: 'en' }),
    subtitle('en signs', { language: 'en', forced: true }),
    subtitle('de', { language: 'de' }),
  ],
};

describe('audio', () => {
  test('none set: the file default', () => {
    expect(picked(ANIME, noPreferences()).audio).toBe('ja');
  });

  test('the first preferred language the file has', () => {
    expect(picked(ANIME, prefer({ audioLanguages: ['fr', 'en', 'ja'] })).audio).toBe('en');
  });

  test('no match: the file default', () => {
    expect(picked(ANIME, prefer({ audioLanguages: ['fr'] })).audio).toBe('ja');
  });

  test("several in the language: the file's default among them, never commentary", () => {
    const tracks = {
      audio: [
        audio('commentary', { language: 'en', title: 'Commentary' }),
        audio('stereo', { language: 'en' }),
        audio('5.1', { language: 'en', default: true }),
      ],
      subtitles: [],
    };
    expect(picked(tracks, prefer({ audioLanguages: ['en'] })).audio).toBe('5.1');
  });

  test('a language with only commentary counts as no match', () => {
    const tracks = { audio: [audio('ja', { language: 'ja', default: true }), audio('en commentary', { language: 'en', title: 'Commentary' })], subtitles: [] };
    expect(picked(tracks, prefer({ audioLanguages: ['en'] })).audio).toBe('ja');
  });

  test('only an English title marks commentary', () => {
    const tracks = { audio: [audio('kommentar', { language: 'de', title: 'Kommentar' }), audio('de', { language: 'de', default: true })], subtitles: [] };
    expect(picked(tracks, prefer({ audioLanguages: ['de'] })).audio).toBe('de');
    expect(picked({ ...tracks, audio: [tracks.audio[0]!] }, prefer({ audioLanguages: ['de'] })).audio).toBe('kommentar');
  });

  test('no default flagged: the first track that is not commentary', () => {
    const tracks = { audio: [audio('commentary', { title: 'Commentary' }), audio('main')], subtitles: [] };
    expect(picked(tracks, noPreferences()).audio).toBe('main');
  });

  test('a file with no audio', () => {
    expect(picked({ audio: [], subtitles: [] }, noPreferences())).toEqual({ audio: null, subtitle: null });
  });
});

describe('subtitles', () => {
  test('none set: only forced ones for the audio, and here the audio has none', () => {
    expect(picked(ANIME, noPreferences()).subtitle).toBeNull();
  });

  test('audio not on the subtitle list: the first listed language, full before SDH', () => {
    expect(picked(ANIME, prefer({ subtitleLanguages: ['fr', 'en'] })).subtitle).toBe('en');
  });

  test('audio on the subtitle list: only forced subtitles for it', () => {
    expect(picked(ANIME, prefer({ audioLanguages: ['en'], subtitleLanguages: ['en'] })).subtitle).toBe('en signs');
  });

  test('always: the listed language even when the audio is in it', () => {
    expect(picked(ANIME, prefer({ audioLanguages: ['en'], subtitleLanguages: ['en'], showSubtitles: 'always' })).subtitle).toBe('en');
  });

  test('never: only forced subtitles for the audio', () => {
    expect(picked(ANIME, prefer({ audioLanguages: ['en'], subtitleLanguages: ['de'], showSubtitles: 'never' })).subtitle).toBe('en signs');
    expect(picked(ANIME, prefer({ subtitleLanguages: ['de'], showSubtitles: 'never' })).subtitle).toBeNull();
  });

  test('only SDH in the language: the SDH track', () => {
    const tracks = { audio: ANIME.audio, subtitles: [subtitle('en sdh', { language: 'en', hearingImpaired: true })] };
    expect(picked(tracks, prefer({ subtitleLanguages: ['en'] })).subtitle).toBe('en sdh');
  });

  test('no match: off', () => {
    expect(picked(ANIME, prefer({ subtitleLanguages: ['fr'], showSubtitles: 'always' })).subtitle).toBeNull();
  });

  test('a forced track is never picked as the full subtitles', () => {
    const forcedOnly = { audio: ANIME.audio, subtitles: [subtitle('en signs', { language: 'en', forced: true })] };
    expect(picked(forcedOnly, prefer({ subtitleLanguages: ['en'], showSubtitles: 'always' })).subtitle).toBeNull();
  });

  test('forced-only file: the forced track for the playing audio, whatever the setting', () => {
    const forcedOnly = {
      audio: ANIME.audio,
      subtitles: [subtitle('ja signs', { language: 'ja', forced: true }), subtitle('en signs', { language: 'en', forced: true })],
    };
    for (const showSubtitles of ['whenAudioUnlisted', 'always', 'never'] as const) {
      expect(picked(forcedOnly, prefer({ showSubtitles })).subtitle).toBe('ja signs');
      expect(picked(forcedOnly, prefer({ audioLanguages: ['en'], showSubtitles })).subtitle).toBe('en signs');
    }
  });

  test('audio with no known language matches no forced track', () => {
    const tracks = {
      audio: [audio('main', { language: 'und', default: true })],
      subtitles: [subtitle('signs', { forced: true }), subtitle('und signs', { language: 'und', forced: true })],
    };
    expect(picked(tracks, prefer({ showSubtitles: 'never' })).subtitle).toBeNull();
    expect(picked({ ...tracks, audio: [audio('main', { default: true })] }, noPreferences()).subtitle).toBeNull();
  });

  test('an image-based track is not a choice', () => {
    expectTypeOf<SubtitleStream>().not.toExtend<SubtitleChoice>();
    expectTypeOf<SubtitleStream & { format: 'text' }>().toExtend<SubtitleChoice>();
  });

  test('audio with no language reads as unlisted', () => {
    const tracks = { audio: [audio('main', { language: 'und', default: true })], subtitles: ANIME.subtitles };
    expect(picked(tracks, prefer({ subtitleLanguages: ['en'] })).subtitle).toBe('en');
  });
});
