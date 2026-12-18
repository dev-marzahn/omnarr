import { describe, expect, test } from 'vite-plus/test';

import { parseRelease, STREAMING_SERVICES } from '../src/index.ts';

const BASE = 'The.Long.Harbor.S01E02.1080p.WEB.h264-GRPA';

describe('parseRelease: cleanup', () => {
  test.each([
    ['mkv', `${BASE}.mkv`],
    ['mp4', `${BASE}.MP4`],
    ['avi', `${BASE}.avi`],
    ['m2ts', `${BASE}.m2ts`],
    ['ts', `${BASE}.ts`],
  ] as const)('strips the .%s extension and records it as the container', (container, raw) => {
    expect(parseRelease(raw, 'series')).toMatchObject({ title: 'The Long Harbor', container, group: 'GRPA' });
  });

  test.each([`${BASE}-Obfuscated`, `${BASE}-postbot`, `${BASE}[eztv]`, `${BASE}[RARTV]`, `${BASE}-Scrambled`, `${BASE}-xpost`, `${BASE}-xpost-Obfuscated`])(
    'strips the re-poster suffix of %s',
    (raw) => {
      expect(parseRelease(raw, 'series')).toMatchObject({ title: 'The Long Harbor', group: 'GRPA', episodes: [{ season: 1, episode: 2 }] });
    },
  );

  test('strips a re-poster suffix before the extension', () => {
    expect(parseRelease(`${BASE}-Obfuscated.mkv`, 'series')).toMatchObject({ title: 'The Long Harbor', container: 'mkv', group: 'GRPA' });
  });

  test.each([`www.example.org - ${BASE}`, `www.Example-Site.net  -  ${BASE}`, `[ www.example.org ] - ${BASE}`, `[www.example.org] ${BASE}`])(
    'strips the website prefix of %s',
    (raw) => {
      expect(parseRelease(raw, 'series')).toMatchObject({ title: 'The Long Harbor', group: 'GRPA', episodes: [{ season: 1, episode: 2 }] });
    },
  );

  test('strips a leading [req] and trims surrounding whitespace', () => {
    for (const raw of [`[req] ${BASE}`, `[REQ]${BASE}`, `  ${BASE}  `]) {
      expect(parseRelease(raw, 'series')).toMatchObject({ title: 'The Long Harbor', group: 'GRPA', episodes: [{ season: 1, episode: 2 }] });
    }
  });

  test('keeps a suffix-like word inside the title, and an unknown extension', () => {
    expect(parseRelease('The.Xpost.Files.S01E01.720p.HDTV.x264-GRPC', 'series')).toMatchObject({ title: 'The Xpost Files', group: 'GRPC' });
    expect(parseRelease(`${BASE}.nfo`, 'series').container).toBeUndefined();
  });

  test('moves bracketed tags between a leading [Group] and the title behind the title', () => {
    expect(parseRelease('[Fansub].[WEB][1080p].Lantern.Keeper-07.[ABCD1234]', 'series')).toMatchObject({
      title: 'Lantern Keeper',
      group: 'Fansub',
      resolution: 1080,
      episodes: [{ absolute: 7 }],
    });
    expect(parseRelease('[Fansub] [WEB] Lantern.Keeper-07', 'series')).toMatchObject({
      title: 'Lantern Keeper',
      group: 'Fansub',
      episodes: [{ absolute: 7 }],
    });
    expect(parseRelease('[Fansub] Lantern Keeper - 07 [1080p]', 'series')).toMatchObject({
      title: 'Lantern Keeper',
      group: 'Fansub',
      resolution: 1080,
      episodes: [{ absolute: 7 }],
    });
  });

  test.each([
    ['[Fansub] Lantern Keeper S2-05v2 [1080p]', { episodes: [{ season: 2, episode: 5 }], revision: { version: 2, real: 0, repack: false } }],
    ['Lantern Keeper S2-01v2', { episodes: [{ season: 2, episode: 1 }], revision: { version: 2, real: 0, repack: false } }],
    ['Lantern.Keeper.S12-03.1080p', { episodes: [{ season: 12, episode: 3 }], resolution: 1080 }],
    ['Lantern Keeper S2-02', { episodes: [{ season: 2, episode: 2 }] }],
    ['Lantern Keeper S2-05', { episodes: [{ season: 2 }, { season: 3 }, { season: 4 }, { season: 5 }] }],
    ['Lantern Keeper S1-10 Complete', { episodes: Array.from({ length: 10 }, (_, i) => ({ season: i + 1 })) }],
    ['Lantern Keeper S2-1080p', { episodes: [{ season: 2 }], resolution: 1080 }],
    ['Lantern Keeper S01-03', { episodes: [{ season: 1 }, { season: 2 }, { season: 3 }] }],
    ['Lantern Keeper S01E05 S2-01', { episodes: [{ season: 1, episode: 5 }] }],
    ['[Grp] Lantern Keeper S2-01-12', { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })) }],
    [
      'Lantern Keeper S2-01-12v2 [1080p]',
      { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })), revision: { version: 2, real: 0, repack: false } },
    ],
    ['Lantern Keeper S2-12-01', { episodes: [] }],
    ['Lantern Keeper S2-01-1080p', { episodes: [{ season: 2, episode: 1 }], resolution: 1080 }],
    ['Lantern.Keeper.S2-01E05-GRP', { episodes: [{ season: 2, episode: 5 }], group: 'GRP' }],
    ['Lantern Keeper S2-01E05-1080p', { episodes: [{ season: 2, episode: 5 }], resolution: 1080 }],
    [
      'Lantern Keeper S2-01E05E06E07',
      {
        episodes: [
          { season: 2, episode: 5 },
          { season: 2, episode: 6 },
          { season: 2, episode: 7 },
        ],
      },
    ],
    [
      'Lantern Keeper S2-01E05-E06-E07',
      {
        episodes: [
          { season: 2, episode: 5 },
          { season: 2, episode: 6 },
          { season: 2, episode: 7 },
        ],
      },
    ],
    [
      '[Grp] Lantern Keeper S2-01v2-12',
      { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })), revision: { version: 2, real: 0, repack: false } },
    ],
    ['[Grp] Lantern Keeper S2-01v10', { episodes: [{ season: 2, episode: 1 }], revision: { version: 10, real: 0, repack: false } }],
    ['Lantern Keeper S2-01E05', { episodes: [{ season: 2, episode: 5 }] }],
    ['[Grp] Lantern Keeper S2-01E05 [1080p]', { episodes: [{ season: 2, episode: 5 }], resolution: 1080, group: 'Grp' }],
    ['Lantern Keeper S2-01-012', { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })) }],
    ['Lantern Keeper S2-001-012', { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })) }],
    ['[Grp] Lantern Keeper S2-01-01', { episodes: [{ season: 2, episode: 1 }] }],
    ['Lantern Keeper S2-01v1000', { episodes: [{ season: 2, episode: 1 }], revision: { version: 1000, real: 0, repack: false } }],
    ['Lantern Keeper S2-01E05v2', { episodes: [{ season: 2, episode: 5 }], revision: { version: 2, real: 0, repack: false } }],
    [
      'Lantern Keeper S2-01E05-06',
      {
        episodes: [
          { season: 2, episode: 5 },
          { season: 2, episode: 6 },
        ],
      },
    ],
    [
      'Lantern Keeper S2-01E05E06',
      {
        episodes: [
          { season: 2, episode: 5 },
          { season: 2, episode: 6 },
        ],
      },
    ],
    ['Lantern Keeper S2-01v2rip', { episodes: [{ season: 2, episode: 1 }], revision: { version: 1, real: 0, repack: false } }],
    ['Lantern.Keeper.S2-01E05-EVO', { episodes: [{ season: 2, episode: 5 }], group: 'EVO' }],
    [
      'Lantern Keeper S2-01E05E06-GRP',
      {
        episodes: [
          { season: 2, episode: 5 },
          { season: 2, episode: 6 },
        ],
        group: 'GRP',
      },
    ],
    [
      'Lantern Keeper S2-01E05E6',
      {
        episodes: [
          { season: 2, episode: 5 },
          { season: 2, episode: 6 },
        ],
      },
    ],
    [
      'Lantern Keeper S2-01E05-6',
      {
        episodes: [
          { season: 2, episode: 5 },
          { season: 2, episode: 6 },
        ],
      },
    ],
    ['Lantern Keeper S2-01-2019', { episodes: [{ season: 2, episode: 1 }], year: 2019 }],
    ['Lantern Keeper S2-01-480', { episodes: [{ season: 2, episode: 1 }] }],
    ['Lantern Keeper S2-01-12-480', { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })), resolution: 480 }],
    [
      'Lantern Keeper S2-01-12v2-480',
      { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })), resolution: 480, revision: { version: 2, real: 0, repack: false } },
    ],
    [
      'Lantern Keeper S2-01-12v2-2019',
      { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })), year: 2019, revision: { version: 2, real: 0, repack: false } },
    ],
    ['[Grp] Lantern Keeper S2-01-480', { episodes: [{ season: 2, episode: 480 }], group: 'Grp' }],
    ['[1080p] Lantern Keeper S1-10', { episodes: Array.from({ length: 10 }, (_, i) => ({ season: i + 1 })), resolution: 1080 }],
    ['[WEB 1080p] Lantern Keeper S1-10', { episodes: Array.from({ length: 10 }, (_, i) => ({ season: i + 1 })), resolution: 1080 }],
  ] as const)('disambiguates season-numbered episode vs season range: %s', (raw, expected) => {
    expect(parseRelease(raw, 'series')).toMatchObject(expected);
  });

  test.each([
    ['Show S02E01-12-480', { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })), resolution: 480 }],
    [
      'Show S01E06E07-720',
      {
        episodes: [
          { season: 1, episode: 6 },
          { season: 1, episode: 7 },
        ],
        resolution: 720,
      },
    ],
    [
      'Show S01E06-E07-720',
      {
        episodes: [
          { season: 1, episode: 6 },
          { season: 1, episode: 7 },
        ],
        resolution: 720,
      },
    ],
    ['Show S02E01-12v2-480', { resolution: 480, revision: { version: 2, real: 0, repack: false } }],
    ['Show S02E01-12-480-GRP', { episodes: Array.from({ length: 12 }, (_, i) => ({ season: 2, episode: i + 1 })), resolution: 480, group: 'GRP' }],
  ] as const)('moves a dashed resolution after a range off it: %s', (raw, expected) => {
    expect(parseRelease(raw, 'series')).toMatchObject(expected);
  });

  test.each([
    ['Show.S01E05-2019', { episodes: [{ season: 1, episode: 5 }], year: 2019 }],
    ['Show S01E05v2-2019', { episodes: [{ season: 1, episode: 5 }], year: 2019, revision: { version: 2, real: 0, repack: false } }],
    [
      'Show S01E05-06-2019',
      {
        episodes: [
          { season: 1, episode: 5 },
          { season: 1, episode: 6 },
        ],
        year: 2019,
      },
    ],
  ] as const)('moves a dashed year after SxxEyy off it: %s', (raw, expected) => {
    expect(parseRelease(raw, 'series')).toMatchObject(expected);
  });

  test('leaves dashed numbers that may be range ends, suffixed tokens, or non-year/non-res alone', () => {
    expect(parseRelease('Show S01E701-720', 'series').episodes).toHaveLength(20);
    expect(parseRelease('Show S01E1990-2000', 'series').episodes).toHaveLength(11);
    expect(parseRelease('Show S20E1999-2001-1080p', 'series')).toMatchObject({
      episodes: [
        { season: 20, episode: 1999 },
        { season: 20, episode: 2000 },
        { season: 20, episode: 2001 },
      ],
      resolution: 1080,
    });
    expect(parseRelease('Show S02E01-12-1080p', 'series')).toMatchObject({ resolution: 1080 });
    expect(parseRelease('Show S01E05-06-720i', 'series').episodes).toEqual([
      { season: 1, episode: 5 },
      { season: 1, episode: 6 },
    ]);
    expect(parseRelease('Show S01E05-06-2019v2', 'series').year).toBeUndefined();
    expect(parseRelease('Show S01E05-1071', 'series').episodes).toEqual([{ season: 1, episode: 5, absolute: 1071 }]);
    expect(parseRelease('Show S01E05-06-12', 'series').episodes).toEqual(Array.from({ length: 8 }, (_, i) => ({ season: 1, episode: i + 5 })));
  });
});

describe('parseRelease: numbers', () => {
  test('reads S02E05 (1071) and S02E05 - 1071 dual numbering into the episode', () => {
    expect(parseRelease('[Fansub] Lantern Keeper S02E05 (1071) [1080p]', 'series').episodes).toEqual([{ season: 2, episode: 5, absolute: 1071 }]);
    expect(parseRelease('Lantern Keeper - S02E05 - 1071 [1080p]', 'series').episodes).toEqual([{ season: 2, episode: 5, absolute: 1071 }]);
  });

  test('does not read a year in brackets, a resolution, or multi-episode absolute numbers', () => {
    expect(parseRelease('The Long Harbor S01E02 (2021) 1080p', 'series').episodes).toEqual([{ season: 1, episode: 2 }]);
    expect(parseRelease('The Long Harbor S01E02 (1080p)', 'series').episodes).toEqual([{ season: 1, episode: 2 }]);
    expect(parseRelease('The Long Harbor S01E02E03 (1071) 1080p', 'series').episodes).toEqual([
      { season: 1, episode: 2 },
      { season: 1, episode: 3 },
    ]);
  });

  test('reads a year before or after episode numbers, not from after quality tokens, title-only years, air dates, or dates in episode titles', () => {
    expect(parseRelease('The.Long.Harbor.2021.S01E01.1080p.WEB.h264-GRPA', 'series').year).toBe(2021);
    expect(parseRelease('Quiet.Signal.S01E02.2026.1080p.WEB', 'series').year).toBe(2026);
    expect(parseRelease('12.2026.S01E01.1080p.WEB.h264-GRPA', 'series').year).toBe(2026);
    expect(parseRelease('Quiet.Signal.S01E156.2026.11', 'series').year).toBe(2026);
    expect(parseRelease('The.Long.Harbor.S01E01.1080p.WEB.h264-2049', 'series').year).toBeUndefined();
    expect(parseRelease('1923.S01E01.1080p.WEB.h264-GRPA', 'series').year).toBeUndefined();
    const daily = parseRelease('Daily.Talk.2024.10.05.720p.HDTV.x264-GRPC', 'series');
    expect(daily.airDate).toBe('2024-10-05');
    expect(daily.year).toBeUndefined();
    expect(parseRelease('Quiet.Signal.S01E155.Capitulo.de.16.11.2026.1080p.WEB.h264-GRPA', 'series').year).toBeUndefined();
    expect(parseRelease('Quiet.Signal.S01E156.2026.11.17.1080p.WEB.h264-GRPA', 'series').year).toBeUndefined();
  });

  test('a year the library read as SxxEyy in a series search is a year, not an episode; S19E95 stays an episode', () => {
    expect(parseRelease('Quiet.Orchard.1995.BluRay.1080p.x264-GRPB', 'series')).toMatchObject({ episodes: [], year: 1995 });
    expect(parseRelease('Quiet.Orchard.S19E95.1080p', 'series').episodes).toEqual([{ season: 19, episode: 95 }]);
  });

  test('marks season 0 as a special', () => {
    expect(parseRelease('The.Long.Harbor.S00E05.1080p', 'series')).toMatchObject({ episodes: [{ season: 0, episode: 5 }], special: true });
  });

  test.each([
    ['Lantern Keeper S02E01.v10', 10],
    ['Lantern Keeper S02E01-12.v3 [1080p]', 3],
    ['Lantern Keeper S02E01v2', 2],
    ['Lantern Keeper S02E01.v1000', 1000],
  ] as const)('reads the version written after the episode mark in %s', (raw, version) => {
    expect(parseRelease(raw, 'series').revision.version).toBe(version);
  });

  test('a word starting with v after the episode mark is no version', () => {
    expect(parseRelease('Lantern Keeper S02E01v2rip', 'series').revision.version).toBe(1);
    expect(parseRelease('Lantern Keeper S02E01.v2rip', 'series').revision.version).toBe(1);
  });
});

describe('parseRelease: video', () => {
  test.each([
    ['2160p.WEB-DL.DV.H.265', ['dv']],
    ['2160p.WEB-DL.DoVi.H.265', ['dv']],
    ['2160p.WEB-DL.HDR10+.H.265', ['hdr10plus']],
    ['2160p.WEB-DL.HDR10P.H.265', ['hdr10plus']],
    ['2160p.WEB-DL.HDR10Plus.H.265', ['hdr10plus']],
    ['2160p.WEB-DL.HDR10.H.265', ['hdr10']],
    ['2160p.WEB-DL.HLG.H.265', ['hlg']],
    ['2160p.WEB-DL.HDR.H.265', ['hdr']],
    ['2160p.WEB-DL.DV.HDR10.H.265', ['dv', 'hdr10']],
    ['2160p.WEB-DL.DV-HDR10+.H.265', ['dv', 'hdr10plus']],
    ['2160p.WEB-DL.HDR.DV.H.265', ['dv', 'hdr']],
    ['1080p.WEB-DL.H.264', []],
  ] as const)('%s → hdr %j', (tags, hdr) => {
    expect(parseRelease(`The.Long.Harbor.S01E01.${tags}-GRPA`, 'series').hdr).toEqual(hdr);
  });

  test('reads no HDR tag from the title', () => {
    expect(parseRelease('HDR.Hunters.S01E01.1080p.WEB.h264-GRPA', 'series').hdr).toEqual([]);
  });

  test.each([
    ['1080p.BluRay.x265.10bit', 10],
    ['1080p.BluRay.x265.10-bit', 10],
    ['1080p.BluRay.Hi10P', 10],
    ['1080p.BluRay.8bit.x264', 8],
    ['1080p.BluRay.x264', undefined],
  ] as const)('%s → bit depth %s', (tags, bitDepth) => {
    expect(parseRelease(`The.Long.Harbor.S01E01.${tags}-GRPA`, 'series').bitDepth).toBe(bitDepth);
  });

  test.each([
    ['1080p.BluRay.AVC', 'h264'],
    ['1080p.BluRay.HEVC', 'h265'],
    ['1080p.BluRay.VC-1', 'vc1'],
    ['1080p.BluRay.VC1', 'vc1'],
    ['1080p.BluRay.DV-VC1', 'vc1'],
    ['576p.DVD.MPEG2', 'mpeg2'],
    ['576p.DVD.MPEG-2', 'mpeg2'],
  ] as const)('%s → videoCodec %s', (tags, videoCodec) => {
    expect(parseRelease(`The.Long.Harbor.S01E01.${tags}-GRPA`, 'series').videoCodec).toBe(videoCodec);
  });
});

describe('parseRelease: audio', () => {
  test.each([
    ['2160p.BluRay.REMUX.TrueHD.7.1.Atmos.HEVC', true],
    ['2160p.WEB-DL.DDP5.1.ATMOS.H.265', true],
    ['1080p.WEB-DL.DDP5.1.H.264', false],
  ] as const)('%s → atmos %s', (tags, atmos) => {
    expect(parseRelease(`Quiet.Orchard.2023.${tags}-GRPB`, 'movie').atmos).toBe(atmos);
  });

  test('reads no Atmos from the title', () => {
    expect(parseRelease('Atmos.Rising.2023.1080p.WEB.h264-GRPB', 'movie').atmos).toBe(false);
  });

  test.each(['2160p.BluRay.DTS-X.7.1', '2160p.BluRay.DTS:X.7.1', '2160p.BluRay.DTSX.7.1'])('%s is DTS:X', (tags) => {
    expect(parseRelease(`Quiet.Orchard.2023.${tags}-GRPB`, 'movie').audioCodec).toBe('dtsx');
  });

  test('keeps DTS-HD otherwise', () => {
    expect(parseRelease('Quiet.Orchard.2023.1080p.BluRay.DTS-HD.MA.5.1-GRPB', 'movie').audioCodec).toBe('dtshd');
  });
});

describe('parseRelease: languages', () => {
  const series = (tags: string) => parseRelease(`The.Long.Harbor.S01E02.${tags}-GRPA`, 'series');

  test('assumes nothing when there is no language tag and records languageAssumed', () => {
    expect(series('1080p.WEB-DL.DDP5.1.H.264')).toMatchObject({ languages: [], notes: ['languageAssumed'] });
  });

  test.each([
    ['GERMAN.1080p.WEB.h264', ['de']],
    ['German.DL.1080p.WEB.h264', ['de', 'multi']],
    ['MULTi.1080p.WEB.h264', ['multi']],
    ['multi.FRENCH.1080p.WEB.h264', ['multi', 'fr']],
    ['TRUEFRENCH.1080p.WEB.h264', ['fr']],
    ['VFF.1080p.WEB.h264', ['fr']],
    ['iTALiAN.1080p.WEB.h264', ['it']],
    ['ITA.ENG.1080p.WEB.h264', ['it', 'en']],
    ['SPANISH.LATINO.1080p.WEB.h264', ['es']],
    ['CASTELLANO.1080p.WEB.h264', ['es']],
    ['BRAZILIAN.1080p.WEB.h264', ['pt']],
    ['DUTCH.1080p.WEB.h264', ['nl']],
    ['FLEMISH.1080p.WEB.h264', ['nl']],
    ['POLISH.1080p.WEB.h264', ['pl']],
    ['RUS.1080p.WEB.h264', ['ru']],
    ['JAPANESE.1080p.WEB.h264', ['ja']],
    ['KOR.1080p.WEB.h264', ['ko']],
    ['MANDARIN.1080p.WEB.h264', ['zh']],
    ['CANTONESE.1080p.WEB.h264', ['zh']],
    ['NORDiC.1080p.WEB.h264', ['sv', 'no', 'da', 'fi']],
    ['SWEDISH.1080p.WEB.h264', ['sv']],
    ['NORWEGIAN.1080p.WEB.h264', ['no']],
    ['DANISH.1080p.WEB.h264', ['da']],
    ['FINNISH.1080p.WEB.h264', ['fi']],
    ['TURKISH.1080p.WEB.h264', ['tr']],
    ['GREEK.1080p.WEB.h264', ['el']],
    ['HUNGARIAN.1080p.WEB.h264', ['hu']],
    ['CZECH.1080p.WEB.h264', ['cs']],
    ['UKRAINIAN.1080p.WEB.h264', ['uk']],
    ['HEBREW.1080p.WEB.h264', ['he']],
    ['ARABIC.1080p.WEB.h264', ['ar']],
    ['HINDI.1080p.WEB.h264', ['hi']],
    ['THAI.1080p.WEB.h264', ['th']],
    ['VIETNAMESE.1080p.WEB.h264', ['vi']],
  ] as const)('%s → %j', (tags, codes) => {
    expect(series(tags)).toMatchObject({ languages: codes, notes: [] });
  });

  test.each([
    ['DE', 'de'],
    ['FR', 'fr'],
    ['IT', 'it'],
    ['ES', 'es'],
    ['NL', 'nl'],
    ['PL', 'pl'],
    ['PT', 'pt'],
    ['RU', 'ru'],
    ['JA', 'ja'],
    ['KO', 'ko'],
    ['ZH', 'zh'],
  ] as const)('the two-letter %s counts', (token, code) => {
    expect(series(`${token}.1080p.WEB.h264`).languages).toEqual([code]);
  });

  test.each(['EN', 'US', 'UK', 'SE', 'NO', 'DK', 'HI'])('the two-letter %s is not on the list, so it does not count', (token) => {
    expect(series(`${token}.1080p.WEB.h264`).languages).toEqual([]);
  });

  test.each([
    ['WEB-DL', '1080p.WEB-DL.H.264'],
    ['WEBDL', '1080p.WEBDL.H.264'],
    ['a DL- compound', 'GERMAN.1080p.WEB.DL-Mux.H.264'],
  ] as const)('%s never adds multi', (_name, tags) => {
    expect(series(tags).languages).not.toContain('multi');
  });

  test('a DL hyphenated onto the group adds no multi', () => {
    expect(parseRelease('Quiet.Orchard.2023.German.1080p.WEB.x264.DL-GRPB', 'movie').languages).toEqual(['de']);
  });

  test('ignores title words, streaming iT, and group names', () => {
    expect(parseRelease('French.Kiss.Road.2023.1080p.WEB.h264-GRPB', 'movie').languages).toEqual([]);
    expect(parseRelease('De.Lange.Haven.2023.1080p.WEB.h264-GRPB', 'movie').languages).toEqual([]);
    expect(parseRelease('Quiet.Orchard.2023.1080p.iT.WEB-DL.DDP5.1.H.264-GRPB', 'movie').languages).toEqual([]);
    expect(parseRelease('Quiet.Orchard.2023.1080p.WEB.h264-VFF', 'movie')).toMatchObject({ group: 'VFF', languages: [] });
  });

  test.each([
    ['DUAL as a token', '1080p.DUAL.WEB-DL.x264', ['multi']],
    ['German before DUAL, in token order', 'German.1080p.WEB-DL.DUAL.AAC2.0.H.264', ['de', 'multi']],
    ['VOF', 'VOF.2160p.WEB.AV1', ['fr']],
    ['MULTi then VOF', 'MULTi.VOF.2160p.WEB.H265', ['multi', 'fr']],
  ] as const)('%s', (_name, tags, codes) => {
    expect(series(tags).languages).toEqual(codes);
  });

  test('DUAL-<group> adds multi, whatever its case', () => {
    expect(parseRelease('The.Long.Harbor.S01E02.1080p.WEB-DL.H.264.DUAL-GRPX', 'series').languages).toEqual(['multi']);
    expect(parseRelease('Quiet.Orchard.2023.1080p.BluRay.REMUX-GRPB.Dual-GRPY', 'movie').languages).toEqual(['multi']);
  });

  test.each(['MSubs', 'MultiSub', 'Multi-Subs'])('%s adds multi subtitles and is no hardcoded subtitle', (token) => {
    expect(series(`1080p.WEB-DL.AAC2.0.H.264.${token}`)).toMatchObject({
      subtitleLanguages: ['multi'],
      hardcodedSubs: false,
      languages: [],
    });
  });

  test('two-letter tokens count only in capitals, so episode title words are no language', () => {
    expect(series('Le.Chateau.de.Cartes.1080p.WEB.h264').languages).toEqual([]);
    expect(series('I.Did.It.My.Way.1080p.WEB.h264').languages).toEqual([]);
    expect(series('DE.1080p.WEB.h264').languages).toEqual(['de']);
  });

  test('a bracketed list of two-letter codes names those languages', () => {
    expect(parseRelease('Quiet Orchard [2023] 2160p UHD Blu-ray [EN-TR] DTS-HD MA 5.1 X265-GRPB', 'movie').languages).toEqual(['en', 'tr']);
    expect(parseRelease('Quiet Orchard 2023 2160p EN-TR X265-GRPB', 'movie').languages).toEqual([]);
  });

  test('DUBBED adds the dubbed note', () => {
    expect(series('GERMAN.DUBBED.720p.WEB.x264')).toMatchObject({ languages: ['de'], notes: ['dubbed'] });
    expect(series('DUBBED.720p.WEB.x264')).toMatchObject({ languages: [], notes: ['dubbed', 'languageAssumed'] });
  });

  test.each([
    ['VOSTFR.1080p.WEB.h264', [], ['fr']],
    ['ENG.SUBS.1080p.WEB.h264', [], ['en']],
    ['GERMAN.ENG.SUBS.1080p.WEB.h264', ['de'], ['en']],
    ['NORDiC.SUBS.1080p.WEB.h264', [], ['sv', 'no', 'da', 'fi']],
    ['1080p.WEB.h264.Multi-Subs', [], ['multi']],
    ['FRENCH.1080p.WEB.h264.MULTi-SUBS', ['fr'], ['multi']],
  ] as const)('%s → audio %j, subtitles %j', (tags, audio, subtitles) => {
    expect(series(tags)).toMatchObject({ languages: audio, subtitleLanguages: subtitles });
  });

  test.each([
    ['HC', true],
    ['KORSUB', true],
    ['SUBBED', true],
  ] as const)('%s → hardcoded %s', (token, hardcoded) => {
    expect(series(`1080p.WEB.${token}.h264`).hardcodedSubs).toBe(hardcoded);
  });
});

describe('parseRelease: streaming', () => {
  test('every streaming service is read directly before WEB-DL', () => {
    for (const service of STREAMING_SERVICES) {
      expect(parseRelease(`The.Long.Harbor.S01E01.1080p.${service}.WEB-DL.DDP5.1.H.264-GRPA`, 'series').streamingService, service).toBe(service);
    }
  });

  test.each(['WEB', 'WEB-DL', 'WEBDL', 'WEBRip', 'webrip'])('reads a streaming service before %s', (tag) => {
    expect(parseRelease(`The.Long.Harbor.S01E01.1080p.NF.${tag}.x264-GRPA`, 'series').streamingService).toBe('NF');
  });

  test('needs a WEB tag right after it', () => {
    expect(parseRelease('The.Long.Harbor.S01E01.NF.1080p.WEB-DL.x264-GRPA', 'series').streamingService).toBeUndefined();
    expect(parseRelease('The.Long.Harbor.S01E01.1080p.BluRay.AMZN.x264-GRPA', 'series').streamingService).toBeUndefined();
  });

  test('matches case-sensitively and ignores title words', () => {
    expect(parseRelease('Quiet.Orchard.2023.IT.WEB-DL.1080p-GRPA', 'movie').streamingService).toBeUndefined();
    expect(parseRelease('Quiet.Orchard.2023.iT.WEB-DL.1080p-GRPA', 'movie').streamingService).toBe('iT');
    expect(parseRelease('The.Long.Harbor.S01E01.Now.WEB-DL.1080p-GRPA', 'series').streamingService).toBeUndefined();
    expect(parseRelease('Max.Web.S01E01.1080p.HDTV.x264-GRPA', 'series').streamingService).toBeUndefined();
  });
});

describe('parseRelease: quality', () => {
  test.each([
    ['an HEVC 10-bit encode', 'Quiet.Orchard.2026.1080p.BluRay.HEVC.10bit.AAC5.1-GRPB', 1080],
    ['a 2160p HEVC encode', 'Quiet.Orchard.2026.2160p.UHD.BluRay.HEVC.10bit.DTS-HD.MA7.1-GRPB', 2160],
    ['an HEVC encode without 10bit', 'Quiet.Orchard.1997.2160p.UHD.BluRay.DoVi.HDR10.HEVC.Atmos.TrueHD.7.1-GRPB', 2160],
  ] as const)('%s is no disc', (_name, raw, resolution) => {
    const parsed = parseRelease(raw, 'movie');
    expect(parsed).toMatchObject({ source: 'bluray', resolution });
    expect(parsed.modifier).toBeUndefined();
  });

  test.each([
    ['COMPLETE', 'Quiet.Orchard.2020.COMPLETE.UHD.BLURAY.HEVC-GRPB'],
    ['an AVC disc', 'Quiet.Orchard.2020.1080p.BluRay.AVC.DTS-HD.MA.5.1-GRPB'],
    ['BDMV', 'Quiet.Orchard.2020.2160p.BluRay.BDMV.HEVC-GRPB'],
  ] as const)('a disc stays a disc: %s', (_name, raw) => {
    expect(parseRelease(raw, 'movie').modifier).toBe('brdisk');
  });

  test.each(['Quiet.Orchard.2026.br.remux.avc-grpb', 'Quiet.Orchard.1972.BD.REMUX.AVC-grpb'])('%s is a Bluray remux', (raw) => {
    expect(parseRelease(raw, 'movie')).toMatchObject({ source: 'bluray', modifier: 'remux' });
  });

  test('a DVD remux is a DVD source with the remux modifier, and an HD-DVD is not a DVD', () => {
    expect(parseRelease('The.Long.Harbor.S01.480p.NTSC.DVD.REMUX.MPEG-2.DD.2.0-grpd86', 'series')).toMatchObject({
      source: 'dvd',
      modifier: 'remux',
    });
    expect(parseRelease('Quiet.Orchard.2007.1080p.HD-DVD.REMUX.VC-1-GRPB', 'movie')).toMatchObject({
      source: 'bluray',
      modifier: 'remux',
    });
  });
});

describe('parseRelease: group', () => {
  test.each([
    ['E-AC-3', 'The.Long.Harbor.S01E06.MULTI.1080p.WEBRip.E-AC-3.5.1.x264-GRPA', 'series', 'GRPA'],
    ['a hyphenated name in an episode title', 'Daily.Talk.2026.11.16.Guest.Ad-Lib.Name.XviD-GRPC', 'series', 'GRPC'],
    ['a service such as U-NEXT', 'Quiet.Orchard.2026.1080p.U-NEXT.WEB-DL.AAC2.0.H.264-GRPB', 'movie', 'GRPB'],
    ['a bracketed language list', 'Quiet Orchard [2026] 2160p Blu-ray [EN-TR] DTS-HD MA 5.1 X265-GRPB', 'movie', 'GRPB'],
    ['MPEG-2', 'The.Long.Harbor.S01.480p.DVD.REMUX.MPEG-2.DD.2.0-grpd86', 'series', 'grpd86'],
    ['VC-1 before a re-tagger Dual-<name>', 'Quiet.Orchard.2009.BluRay.1080p.VC-1.REMUX-GRPB.Dual-GRPY', 'movie', 'GRPB'],
  ] as const)('recovers real group past %s', (_name, raw, kind, expected) => {
    expect(parseRelease(raw, kind).group).toBe(expected);
  });

  test.each([
    ['the group before a re-tagger DUAL-<name>', 'Quiet.Orchard.2025.2160p.BluRay.REMUX-GRPB.DUAL-GRPY', 'movie', 'GRPB'],
    ['the group of DUAL-<group>', 'The.Long.Harbor.S01E02.2160p.WEB-DL.H.265.DUAL-GRPX', 'series', 'GRPX'],
    ['a group with dots', 'Quiet.Orchard.2025.1080p.BluRay.x264-YTS.MX', 'movie', 'YTS.MX'],
    ['a site suffix after the group', 'quiet.orchard.2026.1080p.webrip.x264-grp.gg-grp.bz', 'movie', 'grp'],
    ['a leading anime group', '[Fan-Subs].Lantern.Keeper-07.[1080p]', 'series', 'Fan-Subs'],
  ] as const)('keeps %s', (_name, raw, kind, expected) => {
    expect(parseRelease(raw, kind).group).toBe(expected);
  });

  test.each(['NoGroup', 'NoGrp', 'nogroup'])('%s leaves group undefined', (name) => {
    expect(parseRelease(`Quiet.Orchard.2026.1080p.U-NEXT.WEB-DL.H.264-${name}`, 'movie').group).toBeUndefined();
    expect(parseRelease(`Quiet.Orchard.2026.1080p.WEB-DL.H.264-${name}`, 'movie').group).toBeUndefined();
  });

  test('leaves a release without a group undefined', () => {
    expect(parseRelease('Quiet.Orchard.2026.1080p.WEB-DL', 'movie').group).toBeUndefined();
  });
});

describe('parseRelease: title', () => {
  test('splits a trailing year (and country code) off a series title, leaving year-only and mid-title years alone', () => {
    expect(parseRelease('Copper.Valley.2024.S04E06.1080p.WEB.h264-GRPA', 'series')).toMatchObject({
      title: 'Copper Valley',
      normalizedTitle: 'copper valley',
      year: 2024,
    });
    expect(parseRelease('Copper.Valley.2007.CA.S20E04.1080p.WEB.h264-GRPA', 'series')).toMatchObject({
      title: 'Copper Valley CA',
      normalizedTitle: 'copper valley ca',
      year: 2007,
    });
    const yearOnly = parseRelease('1923.S01E01.1080p.WEB.h264-GRPA', 'series');
    expect(yearOnly.title).toBe('1923');
    expect(yearOnly.year).toBeUndefined();
    expect(parseRelease('Blade.2049.Station.S01E01.1080p.WEB.h264-GRPA', 'series').title).toBe('Blade 2049 Station');
  });

  test('drops the dot after a one-letter word in a dotted title, leaving spaced titles alone', () => {
    expect(parseRelease('I.Know.What.You.Saw.2025.1080p.WEB.h264-GRPB', 'movie').title).toBe('I Know What You Saw');
    expect(parseRelease('J. Edgar Road 2011 1080p WEB h264-GRPB', 'movie').title).toBe('J. Edgar Road');
  });
});
