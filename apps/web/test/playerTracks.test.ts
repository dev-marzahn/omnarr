import type { PlayAudio, PlaySubtitle } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { remuxUrlAt } from '../lib/playerRemux';
import { audioLabel, startingPicks, subtitleLabel } from '../lib/playerTracks';

const audio = (fields: Partial<PlayAudio> = {}): PlayAudio => ({
  remuxUrl: '/v1/file/a',
  language: 'ja',
  channels: 2,
  default: false,
  inPlainFile: false,
  ...fields,
});
const subtitle = (fields: Partial<PlaySubtitle> = {}): PlaySubtitle => ({
  url: '/v1/subtitle/en',
  label: 'English',
  language: 'en',
  default: false,
  forced: false,
  hearingImpaired: false,
  ...fields,
});

describe('the track menu labels', () => {
  test('an audio track by language, with its channels and title beside it', () => {
    expect(audioLabel(audio())).toEqual({ name: 'Japanese', details: ['Stereo'] });
    expect(audioLabel(audio({ language: undefined, channels: 6, title: "Director's commentary" }))).toEqual({
      name: 'Unknown',
      details: ['5.1', "Director's commentary"],
    });
    expect(audioLabel(audio({ channels: 3 })).details).toEqual(['3 channels']);
  });

  test('a subtitle track by language, marked when it is forced or for the hard of hearing', () => {
    expect(subtitleLabel(subtitle()).name).toBe('English');
    expect(subtitleLabel(subtitle({ forced: true })).name).toBe('English (Forced)');
    expect(subtitleLabel(subtitle({ hearingImpaired: true })).name).toBe('English (SDH)');
  });
});

describe('the picks a play starts with', () => {
  test("the Viewer's languages pick the audio, and subtitles in a language they read when the audio isn't one they listed", () => {
    const tracks = { audio: [audio({ language: 'en', default: true }), audio()], subtitles: [subtitle({ language: 'de' }), subtitle()] };
    expect(startingPicks({ ...tracks, preferences: { audioLanguages: ['ja'], subtitleLanguages: ['en'], showSubtitles: 'whenAudioUnlisted' } })).toEqual({
      audio: 1,
      subtitle: 1,
    });
  });
});

describe('a remux link', () => {
  test('starts at the given second, never before zero', () => {
    expect(remuxUrlAt('http://stream/v1/file/x', 754.25)).toBe('http://stream/v1/file/x?t=754.250');
    expect(remuxUrlAt('http://stream/v1/file/x?t=3.000', -2)).toBe('http://stream/v1/file/x?t=0.000');
  });
});
