// Dates as Cardigann definitions read them: `dateparse` and
// `timeparse` with .NET custom format strings (or Go layouts, which Prowlarr
// converts), `timeago` and `reltime`, `fuzzytime`, and FromUnknown for `date`
// fields. Month and day names are the invariant culture's (English), as
// Prowlarr parses them. A time without an offset is UTC. Every date is epoch
// milliseconds; between filters it travels as RFC 1123 text, as in Prowlarr.
//
// Ported from Prowlarr's src/NzbDrone.Core/Parser/DateTimeUtil.cs and
// DateTimeRoutines.cs beside it (by Sergey Stoyan, public domain) at commit
// 46c468c443ff3ebb86fc99347d3a15885d41d1e1.
// Copyright (c) Team Prowlarr and contributors. Licensed under the GNU General
// Public License v3.0 (https://www.gnu.org/licenses/gpl-3.0.html).
// Modified: ported to TypeScript for omnarr; DateTime.ParseExact is
// re-implemented for the specifiers below; the fuzzy reader applies a
// written offset or zone, reads only the years 1900 to 2099, puts two-digit
// years up to 49 in the 2000s, and reads more forms when the date starts the
// text: year first with dots or slashes, day first with dots, and month first
// with dashes.
import { coerceDouble } from './sizes.ts';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const SHORT_MONTHS = MONTHS.map((name) => name.slice(0, 3));
const SHORT_DAYS = DAYS.map((name) => name.slice(0, 3));

const cap = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** Prowlarr's Rfc1123ZPattern, `ddd, dd MMM yyyy HH':'mm':'ss z`, in UTC. */
export function formatRfc1123(ms: number): string {
  const date = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${cap(SHORT_DAYS[date.getUTCDay()]!)}, ${two(date.getUTCDate())} ${cap(SHORT_MONTHS[date.getUTCMonth()]!)} ${date.getUTCFullYear()} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} +0`;
}

type Token = { kind: 'literal'; text: string } | { kind: 'field'; spec: string };

/** The .NET custom format specifiers this parser knows; anything else is a literal or `dateLayout`. */
const SPECIFIERS = /^(d{1,4}|M{1,4}|y{1,5}|h{1,2}|H{1,2}|m{1,2}|s{1,2}|f{1,7}|F{1,7}|t{1,2}|z{1,3}|K|g{1,2})/;

/** A layout's tokens, or the specifier the parser can't read. */
export function tokenizeLayout(layout: string): { ok: true; tokens: Token[] } | { ok: false; detail: string } {
  const tokens: Token[] = [];
  const literal = (text: string) => {
    const last = tokens.at(-1);
    if (last?.kind === 'literal') last.text += text;
    else tokens.push({ kind: 'literal', text });
  };
  for (let i = 0; i < layout.length;) {
    const char = layout[i]!;
    if (char === "'" || char === '"') {
      const end = layout.indexOf(char, i + 1);
      if (end < 0) return { ok: false, detail: `an unclosed quote in "${layout}"` };
      literal(layout.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    if (char === '\\') {
      literal(layout[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (char === '%') {
      i++;
      continue;
    }
    const spec = SPECIFIERS.exec(layout.slice(i))?.[0];
    if (spec) {
      if (spec.startsWith('g') || spec === 'K' || spec.startsWith('F')) return { ok: false, detail: `the specifier "${spec}" in "${layout}"` };
      tokens.push({ kind: 'field', spec });
      i += spec.length;
      continue;
    }
    literal(char === '/' ? '/' : char === ':' ? ':' : char);
    i++;
  }
  return { ok: true, tokens };
}

/** Prowlarr's Go-layout conversion, in its order, for a layout with none of `y`, `h`, `d`. */
function fromGoLayout(layout: string): string {
  const steps: [string, string][] = [
    ['2006', 'yyyy'],
    ['06', 'yy'],
    ['January', 'MMMM'],
    ['Jan', 'MMM'],
    ['01', 'MM'],
    ['Monday', 'dddd'],
    ['Mon', 'ddd'],
    ['02', 'dd'],
    ['2', 'd'],
    ['05', 'ss'],
    ['15', 'HH'],
    ['03', 'hh'],
    ['3', 'h'],
    ['04', 'mm'],
    ['4', 'm'],
    ['5', 's'],
    ['1', 'M'],
    ['.0000', 'ffff'],
    ['.000', 'fff'],
    ['.00', 'ff'],
    ['.0', 'f'],
    ['PM', 'tt'],
    ['pm', 'tt'],
    ['Z07:00', "'Z'zzz"],
    ['Z07', "'Z'zz"],
    ['-07:00', 'zzz'],
    ['-07', 'zz'],
  ];
  return steps.reduce((format, [from, to]) => format.split(from).join(to), layout);
}

/** The layout a `dateparse` argument is parsed with: .NET's when it has `y`, `h` or `d`, else the Go conversion. */
export const dotNetLayout = (layout: string) => (/[yhd]/i.test(layout) ? layout : fromGoLayout(layout));

function readName(rest: string, names: string[]): { index: number; length: number } | undefined {
  const lower = rest.toLowerCase();
  let best: { index: number; length: number } | undefined;
  names.forEach((name, index) => {
    if (lower.startsWith(name) && (!best || name.length > best.length)) best = { index, length: name.length };
  });
  return best;
}

const fromTwoDigitYear = (year: number) => (year <= 49 ? 2000 + year : 1900 + year);

/**
 * DateTime.ParseExact with the invariant culture and no styles: the value
 * must fit the layout exactly. Undefined when it doesn't, or when a day name
 * contradicts the date, as .NET refuses it.
 */
export function parseLayout(value: string, layout: string): number | undefined {
  const tokenized = tokenizeLayout(dotNetLayout(layout));
  if (!tokenized.ok) return undefined;
  const text = value.trim();
  let i = 0;
  let year: number | undefined;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let millis = 0;
  let pm: boolean | undefined;
  let twelveHour = false;
  let offsetMin: number | undefined;
  let weekday: number | undefined;
  const digits = (min: number, max: number) => {
    const match = new RegExp(`^\\d{${min},${max}}`).exec(text.slice(i));
    if (!match) return undefined;
    i += match[0].length;
    return Number(match[0]);
  };
  for (const token of tokenized.tokens) {
    if (token.kind === 'literal') {
      if (!text.startsWith(token.text, i)) return undefined;
      i += token.text.length;
      continue;
    }
    const { spec } = token;
    const c = spec[0]!;
    const n = spec.length;
    let read: number | undefined;
    if (c === 'd' && n >= 3) {
      const name = readName(text.slice(i), n === 3 ? SHORT_DAYS : DAYS);
      if (!name) return undefined;
      weekday = name.index;
      i += name.length;
      continue;
    }
    if (c === 'M' && n >= 3) {
      const name = readName(text.slice(i), n === 3 ? SHORT_MONTHS : MONTHS);
      if (!name) return undefined;
      month = name.index + 1;
      i += name.length;
      continue;
    }
    if (c === 't') {
      const match = /^(AM|PM|A|P)/i.exec(text.slice(i));
      if (!match) return undefined;
      pm = match[0][0]!.toUpperCase() === 'P';
      i += n === 1 ? 1 : match[0].length;
      continue;
    }
    if (c === 'z') {
      const match = (n === 3 ? /^([+-])(\d{1,2}):(\d{2})/ : /^([+-])(\d{1,2})/).exec(text.slice(i));
      if (!match) return undefined;
      offsetMin = (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0));
      i += match[0].length;
      continue;
    }
    if (c === 'f') {
      read = digits(n, n);
      if (read === undefined) return undefined;
      millis = Math.round((read / 10 ** n) * 1000);
      continue;
    }
    if (c === 'y') {
      read = n === 1 ? digits(1, 2) : n === 2 ? digits(2, 2) : digits(n, Math.max(n, 4));
      if (read === undefined) return undefined;
      year = n <= 2 ? fromTwoDigitYear(read) : read;
      continue;
    }
    read = n === 1 ? digits(1, 2) : digits(2, 2);
    if (read === undefined) return undefined;
    if (c === 'd') day = read;
    else if (c === 'M') month = read;
    else if (c === 'H') hour = read;
    else if (c === 'h') {
      hour = read;
      twelveHour = true;
    } else if (c === 'm') minute = read;
    else if (c === 's') second = read;
  }
  if (i !== text.length) return undefined;
  if (twelveHour) {
    if (hour < 1 || hour > 12) return undefined;
    hour %= 12;
  }
  if (pm) hour += hour < 12 ? 12 : 0;
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return undefined;
  const y = year ?? new Date().getUTCFullYear();
  const ms = Date.UTC(y, month - 1, day, hour, minute, second, millis) - (offsetMin ?? 0) * 60_000;
  const check = new Date(Date.UTC(y, month - 1, day));
  if (check.getUTCDate() !== day) return undefined;
  if (weekday !== undefined && check.getUTCDay() !== weekday) return undefined;
  return ms;
}

/** "2 hours 1 day ago" (FromTimeAgo): every number and unit summed; undefined on an unknown unit. */
export function fromTimeAgo(text: string, now: number): number | undefined {
  let str = text.toLowerCase();
  if (str.includes('now')) return now;
  str = str.replace(/,/g, '').replace(/ago/g, '').replace(/and/g, '');
  let ago = 0;
  for (const match of str.matchAll(/\s*?([\d.]+)\s*?([^\d\s.]+)\s*?/g)) {
    const value = coerceDouble(match[1]!);
    const unit = match[2]!;
    const seconds =
      unit.includes('sec') || unit === 's'
        ? 1
        : unit.includes('min') || unit === 'm'
          ? 60
          : unit.includes('hour') || unit.includes('hr') || unit === 'h'
            ? 3600
            : unit.includes('day') || unit === 'd'
              ? 86_400
              : unit.includes('week') || unit.includes('wk') || unit === 'w'
                ? 7 * 86_400
                : unit.includes('month') || unit === 'mo'
                  ? 30 * 86_400
                  : unit.includes('year') || unit === 'y'
                    ? 365 * 86_400
                    : undefined;
    if (seconds === undefined) return undefined;
    ago += value * seconds * 1000;
  }
  return Math.round(now - ago);
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const NAMED_ZONE_HOURS: Record<string, number> = { Z: 0, UTC: 0, GMT: 0, CST: -6, EST: -5, MDT: -6 };
const ZONE = `${Object.keys(NAMED_ZONE_HOURS).join('|')}|[+-](?:0\\d|1[0-4]):?[0-5]\\d`;
const HALF_DAY = '[AaPp]\\.?[Mm]\\.?';
const HOUR = '(?<hour>\\d{1,2})';
const MINUTES = '\\s*:\\s*(?<minute>\\d{2})(?:\\s*:\\s*(?<second>\\d{2})(?:[.,](?<fraction>\\d+))?)?';
const HALF = `\\s*(?<half>${HALF_DAY})`;
const OPTIONAL_ZONE = `(?:\\s*(?<zone>${ZONE}))?`;
const CLOCK_WITH_MINUTES = `${HOUR}${MINUTES}(?:${HALF})?${OPTIONAL_ZONE}`;
const CLOCK_WITH_HOUR_ONLY = `${HOUR}${HALF}${OPTIONAL_ZONE}`;
const ANY_CLOCK = [CLOCK_WITH_MINUTES, CLOCK_WITH_HOUR_ONLY];
const WORD_START = '(?<![\\p{L}\\p{N}_])';
const WORD_END = '(?![\\p{L}\\p{N}_])';

const WHOLE_CLOCK = ANY_CLOCK.map((clock) => new RegExp(`^${clock}$`, 'i'));
const CLOCK_AFTER_DATE = ANY_CLOCK.map((clock) => new RegExp(`^(?:[\\sT,-]+|\\s*at\\s*)${clock}${WORD_END}`, 'u'));
const CLOCK_BEFORE_DATE = [new RegExp(`(?<!\\d)${CLOCK_WITH_MINUTES}(?=$|[\\s,])`, 'u')];
const CLOCK_WITHOUT_DATE = [new RegExp(`(?<=^|\\s|T)${CLOCK_WITH_MINUTES}${WORD_END}`, 'u')];

type ClockParts = Partial<Record<string, string>>;
type Clock = { sinceMidnight: number; zoneOffset: number };

const MIDNIGHT: Clock = { sinceMidnight: 0, zoneOffset: 0 };

function zoneOffsetOf(zone: string): number {
  const named = NAMED_ZONE_HOURS[zone.toUpperCase()];
  if (named !== undefined) return named * HOUR_MS;
  const ahead = Number(zone.slice(1, 3)) * HOUR_MS + Number(zone.slice(-2)) * 60_000;
  return zone.startsWith('-') ? -ahead : ahead;
}

function hourOfDay(hour: number, half: string | undefined): number {
  const isPm = half?.toLowerCase().startsWith('p');
  if (isPm && hour < 12) return hour + 12;
  return half && !isPm && hour === 12 ? 0 : hour;
}

function findClock(forms: RegExp[], text: string): ClockParts | undefined {
  for (const form of forms) {
    const parts = form.exec(text)?.groups;
    if (parts) return parts;
  }
  return undefined;
}

function readClock(text: string): Clock | undefined {
  const trimmed = text.trim();
  if (!trimmed) return MIDNIGHT;
  const parts = findClock(WHOLE_CLOCK, trimmed);
  return parts && clockOf(parts);
}

function clockOf(parts: ClockParts): Clock | undefined {
  const hour = hourOfDay(Number(parts.hour), parts.half);
  const minute = Number(parts.minute ?? 0);
  const second = Number(parts.second ?? 0);
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  const millis = Math.round(Number(`0.${parts.fraction ?? 0}`) * 1000);
  return { sinceMidnight: hour * HOUR_MS + minute * 60_000 + second * 1000 + millis, zoneOffset: parts.zone ? zoneOffsetOf(parts.zone) : 0 };
}

const startOfDay = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;

const instantOf = (day: number, clock: Clock) => day + clock.sinceMidnight - clock.zoneOffset;

const todayInZoneOf = (clock: Clock, now: number) => startOfDay(now + clock.zoneOffset);

const MONTH_NAME = `(?<month>${SHORT_MONTHS.join('|')})[uarychilestmbro]*`;
const ORDINAL = '-?(?:st|nd|rd|th)';

const DATE_FORMS = [
  /(?<!\d)(?<month>\d{1,2})\s*(?<separator>[\\/.])+\s*(?<day>\d{1,2})\s*\k<separator>+\s*(?<year>\d{4}|\d{2})(?!\d)/u,
  /(?<!\d)(?<year>\d{4}|\d{2})\s*-\s*(?<month>\d{1,2})\s*-+\s*(?<day>\d{1,2})(?!\d)/u,
  new RegExp(`${WORD_START}${MONTH_NAME}\\.?\\s+(?<day>\\d{1,2})(?:${ORDINAL})?\\s*,?\\s*(?<year>\\d{4})${WORD_END}`, 'iu'),
  new RegExp(`(?<!:)${WORD_START}(?<day>\\d{1,2})(?:(?:${ORDINAL})?\\s+|-)${MONTH_NAME}(?:\\.?\\s*,?\\s*|-)'?(?<year>\\d{4}|\\d{2})${WORD_END}`, 'iu'),
  new RegExp(`${WORD_START}(?<year>\\d{4})\\s+${MONTH_NAME}\\s+(?<day>\\d{1,2})(?:${ORDINAL})?${WORD_END}`, 'iu'),
  new RegExp(`${WORD_START}${MONTH_NAME}\\s+(?<day>\\d{1,2})\\s+\\d{2}:\\d{2}:\\d{2}\\s+(?:${ZONE})\\s+(?<year>\\d{4})${WORD_END}`, 'iu'),
  new RegExp(`${WORD_START}${MONTH_NAME}\\s+(?<day>\\d{1,2})(?:${ORDINAL})?${WORD_END}`, 'iu'),
];

const WHOLE_TEXT_DATE_FORMS = [
  /^(?<year>\d{4})[/.](?<month>\d{1,2})[/.](?<day>\d{1,2})(?:[\sT,-]+(?<clock>.+))?$/,
  /^(?<month>\d{1,2})-(?<day>\d{1,2})-(?<year>\d{4})(?:[\sT,-]+(?<clock>.+))?$/,
  /^(?<day>\d{1,2})\.(?<month>\d{1,2})\.(?<year>\d{4}|\d{2})(?:[\sT,-]+(?<clock>.+))?$/,
];

const EARLIEST_YEAR = 1900;
const LATEST_YEAR = 2099;

type FoundDate = { day: number | undefined; clock: string | undefined; index: number; written: string };

function findDate(forms: RegExp[], text: string, now: number): FoundDate | undefined {
  for (const form of forms) {
    const match = form.exec(text);
    if (!match?.groups) continue;
    const { year, month = '', day = '', clock } = match.groups;
    return { day: dayOf(year, month, day, now), clock, index: match.index, written: match[0] };
  }
  return undefined;
}

function dayOf(year: string | undefined, month: string, day: string, now: number): number | undefined {
  const isLowercaseWord = /^[a-z]/.test(month);
  if (year === undefined && isLowercaseWord) return undefined;
  const monthIndex = /^\d/.test(month) ? Number(month) - 1 : SHORT_MONTHS.indexOf(month.toLowerCase());
  const written = year === undefined ? new Date(now).getUTCFullYear() : Number(year);
  const fullYear = year?.length === 2 ? fromTwoDigitYear(written) : written;
  if (fullYear < EARLIEST_YEAR || fullYear > LATEST_YEAR) return undefined;
  const ms = Date.UTC(fullYear, monthIndex, Number(day));
  const date = new Date(ms);
  return date.getUTCMonth() === monthIndex && date.getUTCDate() === Number(day) ? ms : undefined;
}

function clockAround(text: string, { index, written }: FoundDate): Clock {
  const parts =
    findClock(CLOCK_AFTER_DATE, text.slice(index + written.length)) ??
    findClock(CLOCK_BEFORE_DATE, text.slice(0, index)) ??
    findClock(CLOCK_BEFORE_DATE, written);
  return (parts && clockOf(parts)) ?? MIDNIGHT;
}

function fromFuzzy(text: string, now: number): number | undefined {
  const str = text.trim().replace(/\s+/g, ' ');
  const date = findDate(DATE_FORMS, str, now);
  if (date?.day !== undefined) return instantOf(date.day, clockAround(str, date));

  const wholeText = findDate(WHOLE_TEXT_DATE_FORMS, str, now);
  if (wholeText) {
    const clock = readClock(wholeText.clock ?? '');
    return wholeText.day !== undefined && clock ? instantOf(wholeText.day, clock) : undefined;
  }

  const clockAlone = findClock(CLOCK_WITHOUT_DATE, str);
  if (date || !clockAlone) return undefined;
  const clock = clockOf(clockAlone);
  return clock && instantOf(todayInZoneOf(clock, now), clock);
}

/**
 * FromUnknown: RFC 1123 text, a Unix time, "now", "… ago", "today",
 * "yesterday", "tomorrow", "<weekday> at …", a date without its year, then
 * the fuzzy reader. Undefined when nothing reads it.
 */
export function fromUnknown(text: string, now: number): number | undefined {
  let str = text.trim();
  const rfc = /^[A-Za-z]{3}, (\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{1,2})$/.exec(str);
  if (rfc) {
    const month = SHORT_MONTHS.indexOf(rfc[2]!.toLowerCase());
    if (month >= 0) return Date.UTC(Number(rfc[3]), month, Number(rfc[1]), Number(rfc[4]), Number(rfc[5]), Number(rfc[6])) - Number(rfc[7]) * 3_600_000;
  }
  if (/^\d+$/.test(str)) return Number(str) * 1000;
  if (str.toLowerCase().includes('now')) return now;
  if (/\bago/i.test(str)) return fromTimeAgo(str, now);
  for (const [word, days] of [
    ['today', 0],
    ['yesterday', -1],
    ['tomorrow', 1],
  ] as const) {
    const match = new RegExp(`\\b${word}(?:[\\s,]+(?:at)?\\s*|[\\s,]*|$)`, 'i').exec(str);
    if (match) {
      const clock = readClock(str.replace(match[0], ''));
      return clock && instantOf(todayInZoneOf(clock, now) + days * DAY_MS, clock);
    }
  }
  const weekday = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+at\s+/i.exec(str);
  if (weekday) {
    const clock = readClock(str.replace(weekday[0], ''));
    if (!clock) return undefined;
    let day = todayInZoneOf(clock, now);
    const want = DAYS.indexOf(weekday[1]!.toLowerCase());
    while (new Date(day).getUTCDay() !== want) day -= DAY_MS;
    return instantOf(day, clock);
  }
  const year = new Date(now).getUTCFullYear();
  const missing = /^(\d{1,2}-\d{1,2})(\s|$)/.exec(str);
  if (missing) str = str.replace(missing[1]!, `${year}-${missing[1]}`);
  const missing2 = /^(\d{1,2}\s+[A-Za-z]{3})\s+(\d{1,2}:\d{1,2}.*)$/.exec(str);
  if (missing2) str = `${missing2[1]} ${year} ${missing2[2]}`;
  return fromFuzzy(str, now);
}
