import type { PlayAudio } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { fileDuration, type StreamLinks, streamFor, type StreamRequest } from '../lib/playerStream';

const audio = (language: PlayAudio['language'], inPlainFile: boolean, remuxUrl = `/v1/file/${language}`): PlayAudio => ({
  remuxUrl,
  language,
  channels: 2,
  default: inPlainFile,
  inPlainFile,
});
const TRACKS = [audio('en', true), audio('ja', false), audio('de', false, '/v1/file/unseekable')];
const KEYFRAME_SECONDS = 5;

const links = (switchesAudioInPlace = false): StreamLinks => ({
  streamUrl: (url) => `http://stream${url}`,
  remuxStart: async (url) =>
    url.includes('unseekable') ? undefined : Math.floor(Number(new URL(url).searchParams.get('t')) / KEYFRAME_SECONDS) * KEYFRAME_SECONDS,
  switchesAudioInPlace,
});
const request = (picked: number | null, fields: Partial<StreamRequest> = {}): StreamRequest => ({
  source: { fileId: 'primary', url: '/v1/file/plain', format: null },
  onPrimary: true,
  audio: TRACKS,
  picked,
  at: 754,
  ...fields,
});
const route = (picked: number | null, fields: Partial<StreamRequest> = {}, inPlace = false) =>
  streamFor(request(picked, fields), links(inPlace), new AbortController().signal);

describe('the stream a play opens', () => {
  test('the plain file, opened at the second, for its own audio or none picked', async () => {
    const plain = { url: 'http://stream/v1/file/plain', startsAt: 0, opensAt: 754, leadInEndsAt: 0, seek: 'inPlace', hears: null };
    expect(await route(0)).toEqual({ stream: plain, picked: 0 });
    expect(await route(null)).toEqual({ stream: plain, picked: null });
  });

  test('a Rung plays as it is, whatever audio is picked', async () => {
    expect((await route(1, { onPrimary: false })).stream.url).toBe('http://stream/v1/file/plain');
  });

  test('where the browser switches audio itself, the plain file plays and the picked track is heard', async () => {
    expect((await route(1, {}, true)).stream).toMatchObject({ url: 'http://stream/v1/file/plain', seek: 'inPlace', hears: 1 });
    expect((await route(0, {}, true)).stream.hears).toBe(0);
  });

  test('other audio is a remux from the second, whose clock starts at its first keyframe and which reloads to seek', async () => {
    expect(await route(1)).toEqual({
      stream: { url: 'http://stream/v1/file/ja?t=754.000', startsAt: 750, opensAt: 0, leadInEndsAt: 754, seek: 'reload', hears: null },
      picked: 1,
    });
  });

  test("a remux whose start can't be found falls back to the plain file and its audio", async () => {
    expect(await route(2)).toEqual({ stream: expect.objectContaining({ url: 'http://stream/v1/file/plain', seek: 'inPlace' }), picked: 0 });
  });

  test("the file's duration is the element's for a whole file, and unknown for a remux", () => {
    const whole = { url: '', startsAt: 0, opensAt: 0, leadInEndsAt: 0, seek: 'inPlace', hears: null } as const;
    expect(fileDuration(whole, 3600)).toBe(3600);
    expect(fileDuration(whole, Infinity)).toBeUndefined();
    expect(fileDuration({ ...whole, seek: 'reload', startsAt: 750 }, 60)).toBeUndefined();
  });
});
