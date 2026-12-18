import { heightClass, type PlayableSources, type PlaySource, type PlaySourceFormat } from '@omnarr/contracts';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import { decodes, type DecodeSupport, preparingHere } from '../lib/playerFormats';
import { heightMenu, playableHeights, qualityLabel } from '../lib/playerHeights';

type Frame = { width: number; height: number };

const format = (frame: Frame, video: Partial<PlaySourceFormat['video']> = {}, rest: Partial<PlaySourceFormat> = {}): PlaySourceFormat => ({
  container: 'mp4',
  heightClass: heightClass(frame),
  video: { codec: 'h264', profile: 'High', bitDepth: 8, hdr: 'sdr', ...video },
  audio: { codec: 'aac', channels: 2 },
  ...rest,
});

const UHD_HDR = format(
  { width: 3840, height: 1600 },
  { codec: 'hevc', profile: 'Main 10', bitDepth: 10, hdr: 'hdr10' },
  { container: 'matroska', bitRateKbps: 40_000 },
);
const RUNG_1080 = format({ width: 1920, height: 800 }, {}, { bitRateKbps: 6160 });
const RUNG_720 = format({ width: 1280, height: 536 }, {}, { bitRateKbps: 3160 });
const RUNG_480 = format({ width: 854, height: 356 }, {}, { bitRateKbps: 1360 });

const source = (url: string, sourceFormat: PlaySourceFormat | null): PlaySource => ({ fileId: url, url, format: sourceFormat });
const LADDER = [source('/primary', UHD_HDR), source('/1080', RUNG_1080), source('/720', RUNG_720), source('/480', RUNG_480)];

const oldTv: DecodeSupport = { typeSupported: (type) => type.includes('avc1.'), hdrDisplay: false };
const hdrTv: DecodeSupport = { typeSupported: () => true, hdrDisplay: true };
const chrome: DecodeSupport = { typeSupported: (type) => !type.startsWith('video/x-matroska'), hdrDisplay: false };
const heightsOn = (device: DecodeSupport, sources = LADDER) => playableHeights(sources, (candidate) => decodes(candidate, device));

describe('what this device decodes', () => {
  const askedTypesOf = (candidate: PlaySourceFormat): string[] => {
    const asked: string[] = [];
    decodes(candidate, {
      typeSupported: (mime) => {
        asked.push(mime);
        return false;
      },
      hdrDisplay: true,
    });
    return asked;
  };

  test('the type asked of the browser names the container and both codecs at a level fit for the height', () => {
    expect(askedTypesOf(RUNG_1080)).toEqual(['video/mp4; codecs="avc1.640028,mp4a.40.2"']);
    expect(askedTypesOf(RUNG_480)).toEqual(['video/mp4; codecs="avc1.64001E,mp4a.40.2"']);
    expect(
      askedTypesOf(
        format({ width: 1920, height: 1080 }, { codec: 'av1', profile: undefined, bitDepth: 10 }, { container: 'webm', audio: { codec: 'opus', channels: 2 } }),
      ),
    ).toEqual(['video/webm; codecs="av01.0.08M.10,opus"']);
    expect(askedTypesOf(format({ width: 1280, height: 720 }, { profile: 'Main' }, { audio: { codec: 'eac3', channels: 6 } }))).toEqual([
      'video/mp4; codecs="avc1.4D401F,ec-3"',
    ]);
  });

  test('Baseline and Constrained Baseline are told apart', () => {
    expect(askedTypesOf(format({ width: 854, height: 480 }, { profile: 'Baseline' }))[0]).toContain('avc1.42001E');
    expect(askedTypesOf(format({ width: 854, height: 480 }, { profile: 'Constrained Baseline' }))[0]).toContain('avc1.42E01E');
  });

  test('Chrome has no Matroska type, so an MKV is also asked about by its codecs in MP4, and plays where they decode', () => {
    const mkv = format({ width: 1920, height: 1080 }, {}, { container: 'matroska' });
    expect(askedTypesOf(mkv)).toEqual(['video/x-matroska; codecs="avc1.640028,mp4a.40.2"', 'video/mp4; codecs="avc1.640028,mp4a.40.2"']);
    expect(decodes(mkv, chrome)).toBe(true);
    expect(preparingHere({ formats: [mkv], rungDue: true }, (candidate) => decodes(candidate, chrome))).toBe(false);
  });

  test('a codec or container the Player has no type for is not decodable, and neither is a file with no known format', () => {
    expect(decodes(format({ width: 720, height: 576 }, { codec: 'mpeg2video' }), hdrTv)).toBe(false);
    expect(decodes(format({ width: 1920, height: 1080 }, {}, { container: 'avi' }), hdrTv)).toBe(false);
    expect(decodes(format({ width: 1920, height: 1080 }, {}, { audio: { codec: 'pcm_s16le', channels: 2 } }), hdrTv)).toBe(false);
    expect(decodes(null, hdrTv)).toBe(false);
  });

  test('HDR plays only on a display that shows HDR, whatever the decoder says', () => {
    expect(decodes(UHD_HDR, { typeSupported: () => true, hdrDisplay: false })).toBe(false);
    expect(decodes(UHD_HDR, hdrTv)).toBe(true);
  });

  test('the Unit page shows Preparing only while a Rung is due and nothing ready plays here', () => {
    const decodable = (candidate: PlaySourceFormat | null) => decodes(candidate, oldTv);
    const playable = (formats: PlayableSources['formats'], rungDue: boolean): PlayableSources => ({ formats, rungDue });
    expect(preparingHere(playable([UHD_HDR], true), decodable)).toBe(true);
    expect(preparingHere(playable([UHD_HDR, RUNG_720], true), decodable)).toBe(false);
    expect(preparingHere(playable([UHD_HDR], false), decodable)).toBe(false);
  });
});

describe('the heights on offer', () => {
  test('heights are labelled by the frame class, not pixel rows: 3840×1600 is 4K, 1920×800 is 1080p', () => {
    expect(heightsOn(hdrTv).map(({ label }) => label)).toEqual(['4K', '1080p', '720p', '480p']);
  });

  test("a device that can't decode the Primary is offered only the Rungs it plays, tallest first", () => {
    expect(heightsOn(oldTv).map(({ label, source: { url } }) => [label, url])).toEqual([
      ['1080p', '/1080'],
      ['720p', '/720'],
      ['480p', '/480'],
    ]);
  });

  test('one entry per height: two files of the same class play the Primary', () => {
    const primary1080 = source('/primary', format({ width: 1920, height: 1080 }, {}, { bitRateKbps: 8000 }));
    expect(heightsOn(hdrTv, [primary1080, source('/1080', RUNG_1080)]).map(({ source: { url } }) => url)).toEqual(['/primary']);
  });

  test('a file with no known format is no height', () => {
    expect(heightsOn(hdrTv, [source('/primary', null)])).toEqual([]);
  });

  test('the menu lists Auto then each height, the current choice checked', () => {
    const chosen: (number | 'auto')[] = [];
    const menu = heightMenu(heightsOn(oldTv), 720, (next) => chosen.push(next));
    expect(menu.map(({ label, checked }) => [label, checked])).toEqual([
      ['Auto', false],
      ['1080p', false],
      ['720p', true],
      ['480p', false],
    ]);
    menu[0]!.onSelect();
    menu[3]!.onSelect();
    expect(chosen).toEqual(['auto', 480]);
  });

  test('the button reads Auto with the height it plays, the height picked by hand, or Auto alone for a file with no height', () => {
    const [, seven] = heightsOn(oldTv);
    expect(qualityLabel('auto', seven)).toBe('Auto (720p)');
    expect(qualityLabel(720, seven)).toBe('720p');
    expect(qualityLabel('auto', undefined)).toBe('Auto');
  });
});

describe('decodesHere decides what plays from this device alone', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  test('only formats this device decodes are playable, regardless of any Platform', async () => {
    const stubBrowser = (canPlay: (type: string) => boolean, hdr: boolean) => {
      vi.resetModules();
      vi.stubGlobal('MediaSource', { isTypeSupported: canPlay });
      vi.stubGlobal('document', { createElement: () => ({ canPlayType: (type: string) => (canPlay(type) ? 'probably' : '') }) });
      vi.stubGlobal('window', { matchMedia: () => ({ matches: hdr }) });
    };

    stubBrowser((type) => type.includes('avc1.'), false);
    const { decodesHere: decodesOnOldTv } = await import('../lib/playerDevice');
    expect(playableHeights(LADDER, decodesOnOldTv).map(({ label }) => label)).toEqual(['1080p', '720p', '480p']);

    stubBrowser(() => true, true);
    const { decodesHere: decodesOnHdrTv } = await import('../lib/playerDevice');
    expect(playableHeights(LADDER, decodesOnHdrTv).map(({ label }) => label)).toEqual(['4K', '1080p', '720p', '480p']);
  });
});
