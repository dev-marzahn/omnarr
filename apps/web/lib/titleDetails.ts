import type { PlayerUnitRow, PlayerWork, TitleDetails, WorkKind } from '@omnarr/contracts';

import { isMovie, plural, runtime, timeLeft } from './player';
import { type CalendarDate, shortDate } from './viewerDates';

const NO_BREAK_SPACE = String.fromCodePoint(0xa0);

const unbroken = (part: string) => part.replaceAll(' ', NO_BREAK_SPACE);

export function episodeFacts(unit: Pick<PlayerUnitRow, 'durationSeconds' | 'airDate' | 'watch'>, today: CalendarDate): string[] {
  return [
    unit.durationSeconds === null ? undefined : runtime(unit.durationSeconds),
    unit.airDate && shortDate(unit.airDate, today),
    unit.watch.watched ? undefined : timeLeft(unit.watch, unit.durationSeconds),
  ]
    .filter((part) => part !== undefined)
    .map(unbroken);
}

function yearsOf(work: Extract<PlayerWork, { kind: 'series' }>): string | undefined {
  if (work.year === undefined) return undefined;
  if (work.endYear === work.year) return String(work.year);
  return `${work.year}–${work.endYear ?? ''}`;
}

function runtimeOf(work: PlayerWork): string | undefined {
  if (work.details.runtimeMin !== undefined) return runtime(work.details.runtimeMin * 60);
  return work.kind === 'movie' && work.durationSeconds !== null ? runtime(work.durationSeconds) : undefined;
}

export function titleFacts(work: PlayerWork): string[] {
  const lead = work.kind === 'series' ? [yearsOf(work), plural(work.seasons, 'season')] : [work.year?.toString()];
  return [...lead, runtimeOf(work)].filter((part) => part !== undefined);
}

export const certificationLabel = ({ certification }: TitleDetails): string | undefined =>
  certification && `${certification.rating} · ${certification.country}`;

export const genresLine = ({ genres }: TitleDetails): string | undefined => (genres.length > 0 ? genres.join(' · ') : undefined);

export function crewLine(kind: WorkKind, { crew }: TitleDetails): { label: string; names: string } | undefined {
  const job = isMovie(kind) ? 'director' : 'creator';
  const names = crew.filter((member) => member.job === job).map((member) => member.name);
  if (names.length === 0) return undefined;
  return { label: isMovie(kind) ? 'Directed by' : 'Created by', names: names.join(', ') };
}

export const castCharacter = (character?: string): string | undefined => character && `as ${character}`;
