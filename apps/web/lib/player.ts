import type { PlayerUnitCard, PlayerUnitRow, PlayerWorkCard, UnitWatch, WorkKind } from '@omnarr/contracts';

export const isMovie = (kind: WorkKind): boolean => kind === 'movie';

export const LIBRARY_TYPES = ['all', 'series', 'movies'] as const;
export type LibraryType = (typeof LIBRARY_TYPES)[number];
export type ViewerLibraryState = { q: string; type: LibraryType };

const one = (value: unknown): string => (typeof value === 'string' ? value : '');

export const libraryTypeOf = (value: unknown): LibraryType => LIBRARY_TYPES.find((known) => known === value) ?? 'all';

export function viewerLibraryState(query: Record<string, unknown>): ViewerLibraryState {
  return { q: one(query.q), type: libraryTypeOf(query.type) };
}

export function viewerLibraryQuery({ q, type }: ViewerLibraryState): Record<string, string> {
  const trimmed = q.trim();
  return { ...(trimmed ? { q: trimmed } : {}), ...(type === 'all' ? {} : { type }) };
}

const sortKey = (title: string) => title.replace(/^the\s+/i, '').toLocaleLowerCase();

export const byTitle = (a: PlayerWorkCard, b: PlayerWorkCard): number => sortKey(a.title).localeCompare(sortKey(b.title));

export function shownWorks(series: PlayerWorkCard[], movies: PlayerWorkCard[], { q, type }: ViewerLibraryState): PlayerWorkCard[] {
  const needle = q.trim().toLocaleLowerCase();
  const pool = type === 'series' ? series : type === 'movies' ? movies : [...series, ...movies];
  return pool.filter((work) => work.title.toLocaleLowerCase().includes(needle)).sort(byTitle);
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function runtime(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${minutes} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}

const lengthOf = (work: PlayerWorkCard): string | undefined =>
  work.kind === 'series' ? plural(work.seasons, 'season') : work.durationSeconds === null ? undefined : runtime(work.durationSeconds);

export const cardLine = (work: PlayerWorkCard): string => [work.year, lengthOf(work)].filter((part) => part !== undefined).join(' · ');

export const episodeCode = (unit: Pick<PlayerUnitRow, 'season' | 'episode'>): string => `S${unit.season ?? 0} · E${unit.episode ?? 0}`;

type NamedUnit = Pick<PlayerUnitCard, 'season' | 'episode' | 'title' | 'work'>;
export type PlayerNames = { title: string; workTitle: string; context: string };

export function playerNames(inLibrary: NamedUnit | null | undefined, onPhone: NamedUnit | undefined): PlayerNames {
  const unit = inLibrary ?? onPhone;
  if (!unit) return { title: '', workTitle: '', context: '' };
  const { work } = unit;
  const context = isMovie(work.kind) ? (work.year?.toString() ?? '') : `${work.title} · ${episodeCode(unit)}`;
  return { title: unit.title ?? work.title, workTitle: work.title, context };
}

export function timeLeft(watch: UnitWatch, durationSeconds: number | null): string | undefined {
  if (watch.resumeSeconds === null || durationSeconds === null) return undefined;
  return `${runtime(durationSeconds - watch.resumeSeconds)} left`;
}

export function progressOf(watch: UnitWatch, durationSeconds: number | null): number | null {
  if (watch.resumeSeconds === null || !durationSeconds) return null;
  return Math.min(1, watch.resumeSeconds / durationSeconds);
}

export type PlayAction = { label: string; icon: string; at: number };

export function playActions(watch: UnitWatch, code?: string): { main: PlayAction; startOver?: PlayAction } {
  const startOver = { label: 'Start over', icon: 'i-lucide-rotate-ccw', at: 0 };
  if (watch.resumeSeconds === null) return { main: { label: code ? `Play ${code}` : 'Play', icon: 'i-lucide-play', at: 0 } };
  return { main: { label: `Resume from ${clock(watch.resumeSeconds)}`, icon: 'i-lucide-play', at: watch.resumeSeconds }, startOver };
}

const SPECIALS = 0;
const seasonRank = (season: number) => (season === SPECIALS ? Infinity : season);

export function seasonsOf(units: PlayerUnitRow[]): number[] {
  return [...new Set(units.map((unit) => unit.season ?? SPECIALS))].sort((a, b) => seasonRank(a) - seasonRank(b));
}

export const seasonLabel = (season: number): string => (season === SPECIALS ? 'Specials' : `Season ${season}`);

export function neighbours(units: PlayerUnitRow[], unitId: string): { previous?: PlayerUnitRow; next?: PlayerUnitRow } {
  const index = units.findIndex((unit) => unit.unitId === unitId);
  if (index < 0) return {};
  return { previous: units[index - 1], next: units[index + 1] };
}

const PLAY_PREFIX = '/watch/play/';
export const playPath = (unitId: string, at: number): string => `${PLAY_PREFIX}${unitId}?at=${Math.floor(at)}`;
export const isPlayPath = (path: string): boolean => path.startsWith(PLAY_PREFIX);

export function startAt(query: Record<string, unknown>): number {
  const seconds = Number(one(query.at));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

export const SAVE_EVERY_MS = 10_000;
export const CONTROLS_HIDE_MS = 3_000;
export const RENEW_BEFORE_EXPIRY_MS = 60_000;
export const DROPPED_AFTER_MS = 60_000;
export const SEEK_STEP_SECONDS = 10;
