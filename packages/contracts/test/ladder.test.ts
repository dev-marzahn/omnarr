import { describe, expect, test } from 'vite-plus/test';

import { JobPayload, JobResult } from '../src/jobs.ts';
import { heightClass, heightLabel, RUNG_HEIGHTS, RungHeight, rungSizeBytes, rungsToMake, rungTarget } from '../src/ladder.ts';
import { compare, type AudioStream, type ProbeSummary, type VideoStream } from '../src/playback.ts';

const flags = { default: true, forced: false, hearingImpaired: false };

const video = (overrides: Partial<VideoStream> = {}): VideoStream => ({
  index: 0,
  kind: 'video',
  codec: 'h264',
  width: 1920,
  height: 1080,
  bitDepth: 8,
  pixFmt: 'yuv420p',
  interlaced: false,
  hdr: 'sdr',
  bitRateKbps: 4000,
  ...flags,
  ...overrides,
});

const stereoAac: AudioStream = { index: 1, kind: 'audio', codec: 'aac', channels: 2, bitRateKbps: 160, ...flags };

const mp4 = (videoStream: VideoStream, audioStream: AudioStream = stereoAac): ProbeSummary => ({
  container: 'mp4',
  durationMs: 2_640_000,
  streams: [videoStream, audioStream],
});

const UHD_HDR = mp4(video({ codec: 'hevc', width: 3840, height: 2160, bitDepth: 10, hdr: 'hdr10', bitRateKbps: 40_000 }), {
  ...stereoAac,
  codec: 'eac3',
  channels: 6,
});
const FULL_HD_H264 = mp4(video());
const HD_H264 = mp4(video({ width: 1280, height: 720, bitRateKbps: 2500 }));
const EVERY_RUNG = [...RUNG_HEIGHTS];

describe('rungTarget', () => {
  test('is H.264 8-bit SDR at the Rung height and bitrate, AAC stereo, in MP4 with its subtitles kept inside', () => {
    expect(rungTarget(720)).toEqual({
      containers: ['mp4'],
      video: { codecs: ['h264'], maxHeight: 720, maxBitrateKbps: 3000, hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 8 } },
      audio: { codecs: ['aac'], maxChannels: 2 },
      subtitles: { mode: 'keep', textFormats: [] },
    });
  });

  test('a file it describes fits it, embedded text subtitles included', () => {
    const movText = { index: 2, kind: 'subtitle' as const, codec: 'mov_text', default: false, forced: false, hearingImpaired: false, format: 'text' as const };
    for (const height of RUNG_HEIGHTS) {
      const width = Math.round((height * 16) / 9);
      expect(compare(mp4(video({ width, height, bitRateKbps: 1000 })), rungTarget(height)).fits).toBe(true);
      const withSubtitles = mp4(video({ width, height, bitRateKbps: 1000 }));
      expect(compare({ ...withSubtitles, streams: [...withSubtitles.streams, movText] }, rungTarget(height)).fits).toBe(true);
    }
  });
});

describe('rungsToMake', () => {
  test('a 4K HDR Primary gets every ticked Rung', () => {
    expect(rungsToMake(UHD_HDR, EVERY_RUNG)).toEqual([1080, 720, 480]);
    expect(rungsToMake(UHD_HDR, [480, 1080])).toEqual([1080, 480]);
  });

  test('an H.264 SDR 1080p Primary is the 1080p Rung already, whatever its bitrate, container or audio', () => {
    expect(rungsToMake(FULL_HD_H264, EVERY_RUNG)).toEqual([720, 480]);
    expect(rungsToMake({ ...mp4(video({ bitRateKbps: 12_000 }), { ...stereoAac, codec: 'eac3', channels: 6 }), container: 'matroska' }, [1080])).toEqual([]);
  });

  test('a 720p H.264 SDR Primary gets no Rung at or above its class', () => {
    expect(rungsToMake(HD_H264, [1080, 720])).toEqual([]);
    expect(rungsToMake(HD_H264, EVERY_RUNG)).toEqual([480]);
  });

  test('a Primary in a Rung class but not H.264 8-bit SDR gets that Rung', () => {
    expect(rungsToMake(mp4(video({ codec: 'hevc', bitDepth: 10 })), [1080])).toEqual([1080]);
    expect(rungsToMake(mp4(video({ hdr: 'hdr10' })), [1080])).toEqual([1080]);
    expect(rungsToMake(mp4(video({ bitDepth: 10, pixFmt: 'yuv420p10le' })), [1080])).toEqual([1080]);
  });

  test('a 1920x800 HEVC HDR Primary is in the 1080p class and gets both ticked Rungs', () => {
    expect(rungsToMake(mp4(video({ codec: 'hevc', width: 1920, height: 800, bitDepth: 10, hdr: 'hdr10' })), [1080, 720])).toEqual([1080, 720]);
  });

  test('a Primary below 480p gets none', () => {
    expect(rungsToMake(mp4(video({ width: 640, height: 360 })), EVERY_RUNG)).toEqual([]);
  });

  test('nothing is ticked, or the Primary has no video: none', () => {
    expect(rungsToMake(UHD_HDR, [])).toEqual([]);
    expect(rungsToMake({ container: 'mp4', streams: [stereoAac] }, EVERY_RUNG)).toEqual([]);
  });
});

describe('heightClass and heightLabel: the class the width or the height reaches, whichever is higher', () => {
  test.each([
    [3840, 2160, 2160, '4K'],
    [3840, 1600, 2160, '4K'],
    [2560, 1440, 1440, '1440p'],
    [1920, 1080, 1080, '1080p'],
    [1920, 1088, 1080, '1080p'],
    [1920, 800, 1080, '1080p'],
    [1440, 1080, 1080, '1080p'],
    [1366, 768, 720, '720p'],
    [1280, 536, 720, '720p'],
    [854, 356, 480, '480p'],
    [720, 576, 480, '480p'],
    [640, 360, 360, '360p'],
  ])('%ix%i is %ip, "%s"', (width, height, frame, label) => {
    expect(heightClass({ width, height })).toBe(frame);
    expect(heightLabel(heightClass({ width, height }))).toBe(label);
  });
});

test("a Rung's estimated size is its video and audio bitrate over the duration", () => {
  expect(rungSizeBytes(720, 1_000)).toBe(((3000 + 160) * 1000) / 8);
  expect(rungSizeBytes(1080, 2_640_000)).toBe(Math.round(((6000 + 160) * 2_640_000) / 8));
});

test('RungHeight takes the three heights and nothing else', () => {
  expect(RUNG_HEIGHTS.map((height) => RungHeight.parse(height))).toEqual([1080, 720, 480]);
  expect(RungHeight.safeParse(2160).success).toBe(false);
});

test('the rung job class: its payload and result', () => {
  const payload = {
    class: 'rung',
    renditionId: 'r1',
    sourceFileId: 'f1',
    sourcePath: '/data/library/series/Show/S01E01.mkv',
    sourceInode: '2049:1',
    height: 720,
    target: rungTarget(720),
    outputPath: '/data/ladder/series/Show/S01E01 - 720p.mp4',
  };
  expect(JobPayload.parse(payload)).toEqual(payload);
  expect(JobPayload.safeParse({ ...payload, height: 2160 }).success).toBe(false);
  const result = { class: 'rung', outputPath: payload.outputPath, sizeBytes: 1, inode: '2049:2', probe: HD_H264 };
  expect(JobResult.parse(result)).toEqual(result);
});
