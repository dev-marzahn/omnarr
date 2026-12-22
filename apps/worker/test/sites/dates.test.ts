// Dates and sizes: `dateparse` with .NET custom format strings and Go
// layouts, `timeago`, `fuzzytime` and the `date` field's FromUnknown, and
// Prowlarr's GetBytes. Times without an offset are UTC (the worker's zone).
import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { formatRfc1123, fromTimeAgo, fromUnknown, parseLayout } from '../../src/sites/dates.ts';
import { coerceDouble, coerceInt, parseBytes } from '../../src/sites/sizes.ts';

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const utc = (...parts: [number, number, number, number?, number?, number?]) =>
  Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3] ?? 0, parts[4] ?? 0, parts[5] ?? 0);

describe('parseLayout (.NET custom formats)', () => {
  test.each([
    ['2025-03-04 05:06:07 +02:00', 'yyyy-MM-dd HH:mm:ss zzz', utc(2025, 3, 4, 3, 6, 7)],
    ['2025-03-04 05:06 -00:00', 'yyyy-MM-dd HH:mm zzz', utc(2025, 3, 4, 5, 6)],
    ['Tue, 04 Mar 2025 05:06:07 +00:00', 'ddd, dd MMM yyyy HH:mm:ss zzz', utc(2025, 3, 4, 5, 6, 7)],
    ['4 March 2025 05:06:07 +01:00', 'd MMMM yyyy HH:mm:ss zzz', utc(2025, 3, 4, 4, 6, 7)],
    ['Mar 4, 2025, 5 PM +00:00', 'MMM d, yyyy, h tt zzz', utc(2025, 3, 4, 17)],
    ['Mar 4 2025 - 5:06AM +00:00', 'MMM d yyyy - h:mmtt zzz', utc(2025, 3, 4, 5, 6)],
    ['04 Mar 25 05:06:07 +00:00', 'dd MMM yy HH:mm:ss zzz', utc(2025, 3, 4, 5, 6, 7)],
    ['04.03.2025', 'dd.MM.yyyy', utc(2025, 3, 4)],
    ['4-03-2025, 05:06 +00:00', 'd-MM-yyyy, HH:mm zzz', utc(2025, 3, 4, 5, 6)],
    ['2025/03/04 05:06 +00:00', 'yyyy/MM/dd HH:mm zzz', utc(2025, 3, 4, 5, 6)],
    ['12 Mar 99 +00:00', 'dd MMM yy zzz', utc(1999, 3, 12)],
  ])('%s with %s', (value, layout, expected) => {
    expect(parseLayout(value, layout)).toBe(expected);
  });

  test('a value that does not fit the layout, or names the wrong weekday, gives undefined', () => {
    expect(parseLayout('2025-03-04', 'dd.MM.yyyy')).toBeUndefined();
    expect(parseLayout('Mon, 04 Mar 2025 05:06:07 +00:00', 'ddd, dd MMM yyyy HH:mm:ss zzz')).toBeUndefined();
  });

  test('a Go layout is converted as Prowlarr does', () => {
    expect(parseLayout('2025-03-04 05:06:07', '2006-01-02 15:04:05')).toBe(utc(2025, 3, 4, 5, 6, 7));
  });
});

describe('fromTimeAgo and fromUnknown', () => {
  test('timeago sums every unit', () => {
    expect(fromTimeAgo('2 hours, 1 day ago', NOW)).toBe(NOW - 26 * 3_600_000);
    expect(fromTimeAgo('3 wk', NOW)).toBe(NOW - 21 * 86_400_000);
    expect(fromTimeAgo('just now', NOW)).toBe(NOW);
  });

  test('the formats a date field is read in', () => {
    expect(fromUnknown(formatRfc1123(utc(2025, 3, 4, 5, 6, 7)), NOW)).toBe(utc(2025, 3, 4, 5, 6, 7));
    expect(fromUnknown('1741064767', NOW)).toBe(1_741_064_767_000);
    expect(fromUnknown('5 mins ago', NOW)).toBe(NOW - 300_000);
    expect(fromUnknown('Today 14:22', NOW)).toBe(utc(2026, 11, 20, 14, 22));
    expect(fromUnknown('Yesterday, 2:30 pm', NOW)).toBe(utc(2026, 11, 19, 14, 30));
    expect(fromUnknown('2025-03-04 05:06:07', NOW)).toBe(utc(2025, 3, 4, 5, 6, 7));
    expect(fromUnknown('2025-03-04T05:06:07+02:00', NOW)).toBe(utc(2025, 3, 4, 3, 6, 7));
    expect(fromUnknown('2021-10-19T06:10:15.772Z', NOW)).toBe(utc(2021, 10, 19, 6, 10, 15) + 772);
    expect(fromUnknown('03/04/2025', NOW)).toBe(utc(2025, 3, 4));
    expect(fromUnknown('4 Mar 2025', NOW)).toBe(utc(2025, 3, 4));
    expect(fromUnknown('Mar 4, 2025 5:06 PM', NOW)).toBe(utc(2025, 3, 4, 17, 6));
    expect(fromUnknown('11-05 10:00', NOW)).toBe(utc(2026, 11, 5, 10));
  });

  test.each([
    ['Today at 00:48', utc(2026, 11, 20, 0, 48)],
    ['Today12:34:56 +01:00', utc(2026, 11, 20, 11, 34, 56)],
    ['Yesterday 22:50 +08:00', utc(2026, 11, 19, 14, 50)],
    ['Friday at 05:11', utc(2026, 11, 20, 5, 11)],
    ['Saturday at 05:11', utc(2026, 11, 14, 5, 11)],
    ['08.10.2022 12:34', utc(2022, 8, 10, 12, 34)],
    ['08.25.2022 12:34:56', utc(2022, 8, 25, 12, 34, 56)],
    ['08/09/2022 17:37:03', utc(2022, 8, 9, 17, 37, 3)],
    ['2022-08-09 17:37', utc(2022, 8, 9, 17, 37)],
    ['2022-08-07T20:56:06+0200', utc(2022, 8, 7, 18, 56, 6)],
    ['Sun, 07 Aug 2022 20:56:06 +0000', utc(2022, 8, 7, 20, 56, 6)],
    ['10 August 2022 09:05', utc(2022, 8, 10, 9, 5)],
  ])('a definition feeds "%s"', (text, expected) => {
    expect(fromUnknown(text, NOW)).toBe(expected);
  });

  test("today is the site's day when the text carries its offset", () => {
    const lateEvening = utc(2026, 11, 20, 20);
    expect(fromUnknown('Today 00:35 +08:00', lateEvening)).toBe(utc(2026, 11, 20, 16, 35));
  });

  test.each([
    ['Member since:  \t10-Feb-2008', utc(2008, 2, 10)],
    ["Last Update: 18:16 11 Feb '08 ", utc(2008, 2, 11, 18, 16)],
    ['date\tTue, Feb 10, 2008 at 11:06 AM', utc(2008, 2, 10, 11, 6)],
    ['see at 12/31/2007 14:16:32', utc(2007, 12, 31, 14, 16, 32)],
    ['sack finish 14:16:32 November 15 2008, 1-144 app', utc(2008, 11, 15, 14, 16, 32)],
    ['Genesis Message - Wed 04 Feb 08 - 19:40', utc(2008, 2, 4, 19, 40)],
    ['The day 07/31/07 14:16:32 is ', utc(2007, 7, 31, 14, 16, 32)],
    [' 2008 within the U.S. at 14:16:32', utc(2026, 11, 20, 14, 16, 32)],
    ['5th November, 1994, 8:15:30 pm', utc(1994, 11, 5, 20, 15, 30)],
    ['7 boxes January 31 , 14:16:32.', utc(2026, 1, 31, 14, 16, 32)],
    ['the blue sky of Sept  30th  2008 14:16:32', utc(2008, 9, 30, 14, 16, 32)],
    [' e.g. 1997-07-16T19:20:30+01:00', utc(1997, 7, 16, 18, 20, 30)],
    ['later 12.31.08 and before 1.01.09', utc(2008, 12, 31)],
    ['Expires  14:16:32 January 31-st.', utc(2026, 1, 31, 14, 16, 32)],
    ['Expires DEC 22, 2010.', utc(2010, 12, 22)],
    ['2008 Feb 10', utc(2008, 2, 10)],
    ['Version: 1.0.0.692 04/21/11 12:30am ', utc(2011, 4, 21, 0, 30)],
    ['Version: Thu Aug 06 22:32:15 MDT 2009 ', utc(2009, 8, 7, 4, 32, 15)],
  ])('DateTimeRoutines documents "%s"', (text, expected) => {
    expect(fromUnknown(text, NOW)).toBe(expected);
  });

  test.each([
    ['25.12.2025 10:30', utc(2025, 12, 25, 10, 30)],
    ['2024/05/10', utc(2024, 5, 10)],
    ['03-04-2025', utc(2025, 3, 4)],
    ['22-08-09', utc(2022, 8, 9)],
    ['12/31/49', utc(2049, 12, 31)],
    ['12/31/50', utc(1950, 12, 31)],
    ['4 mar 2025 12:05 p.m.', utc(2025, 3, 4, 12, 5)],
    ['Mar. 4, 2025, 5 PM', utc(2025, 3, 4, 17)],
    ['2:30 PM', utc(2026, 11, 20, 14, 30)],
    ['2025-03-04 23:06 EST', utc(2025, 3, 5, 4, 6)],
  ])('the neighbour form "%s"', (text, expected) => {
    expect(fromUnknown(text, NOW)).toBe(expected);
  });

  test.each([
    'soon',
    'The Show S01E02 1080p WEB-DL DDP5.1 H.264-GRP',
    'Show.2024.05.10.1080p.WEB',
    '2024.05.10 Show',
    'The March 2011',
    'you may 10 times',
    '3 AM Club',
    '1.46 GB',
    '12.345.678',
    '1,234,567',
    '31.5',
    '25/12/2025 10:30',
    'Feb 30 2024',
    '03-13-25',
  ])('"%s" is no date', (text) => {
    expect(fromUnknown(text, NOW)).toBeUndefined();
  });
});

describe('sizes (GetBytes)', () => {
  test('binary and SI unit aliases match and each step scales by 1024', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 500 }), (n) => {
        const kib = parseBytes(`${n} KiB`);
        const mib = parseBytes(`${n} MiB`);
        const gib = parseBytes(`${n} GiB`);
        const tib = parseBytes(`${n} TiB`);
        expect(parseBytes(`${n} KB`)).toBe(kib);
        expect(parseBytes(`${n} MB`)).toBe(mib);
        expect(parseBytes(`${n} GB`)).toBe(gib);
        expect(parseBytes(`${n} TB`)).toBe(tib);
        expect(mib).toBe(kib * 1024);
        expect(gib).toBe(mib * 1024);
        expect(tib).toBe(gib * 1024);
      }),
      { numRuns: 40 },
    );
  });

  test.each([
    ['1.5 GiB', 1_610_612_736],
    ['1.5 GB', 1_610_612_736],
    ['700 MB', 734_003_200],
    ['2 TB', 2_199_023_255_552],
    ['512 KiB', 524_288],
    ['1,5 GB', 1_610_612_736],
    ['1.234,5 MB', 1_294_467_072],
    ['12345', 12_345],
    ['n/a', 0],
  ])('%s', (text, bytes) => {
    expect(parseBytes(text)).toBe(bytes);
  });

  test('coerce reads digits and treats a dash as zero', () => {
    expect(coerceInt('1,024')).toBe(1024);
    expect(coerceInt('-')).toBe(0);
    expect(coerceDouble('0.5')).toBe(0.5);
  });
});
