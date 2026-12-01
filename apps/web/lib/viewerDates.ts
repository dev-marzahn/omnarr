export type CalendarDate = string;

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;

const pad = (n: number) => String(n).padStart(2, '0');

export const localDate = (now: Date): CalendarDate => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export const msToNextLocalDay = (now: Date): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();

const utcMidnight = (date: CalendarDate): Date => new Date(`${date}T00:00:00Z`);

const daysFrom = (today: CalendarDate, date: CalendarDate): number => Math.round((utcMidnight(date).getTime() - utcMidnight(today).getTime()) / DAY_MS);

const format = (date: CalendarDate, parts: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat('en-GB', { ...parts, timeZone: 'UTC' }).format(utcMidnight(date));

const sameYear = (today: CalendarDate, date: CalendarDate) => today.slice(0, 4) === date.slice(0, 4);

export function shortDate(date: CalendarDate, today: CalendarDate): string {
  return format(date, sameYear(today, date) ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dayWords(date: CalendarDate, today: CalendarDate): string {
  const days = daysFrom(today, date);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < WEEK_DAYS) return format(date, { weekday: 'short', day: 'numeric', month: 'short' });
  return shortDate(date, today);
}
