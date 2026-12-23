import type { PlayDto, UnitWatch } from './dto/player.ts';
import type { Marker } from './markers.ts';

export const WATCHED_FROM_FRACTION = 0.9;
export const RESUME_FROM_FRACTION = 0.05;

export type WatchTimeline = Pick<PlayDto, 'durationSeconds' | 'markers'>;

export const UNKNOWN_TIMELINE: WatchTimeline = { durationSeconds: null, markers: {} };

export type StoredWatch = { positionSeconds: number; watched: boolean };

export const markedAs = (watched: boolean): StoredWatch => ({ positionSeconds: 0, watched });

export const reachesCredits = (seconds: number, credits: Marker): boolean => seconds >= credits.startSeconds;

function reachesWatched(seconds: number, { durationSeconds, markers: { credits } }: WatchTimeline): boolean {
  if (credits) return reachesCredits(seconds, credits);
  return durationSeconds !== null && seconds > durationSeconds * WATCHED_FROM_FRACTION;
}

export const stoppedAt = (seconds: number, watchedBefore: boolean, timeline: WatchTimeline): StoredWatch =>
  reachesWatched(seconds, timeline) ? markedAs(true) : { positionSeconds: seconds, watched: watchedBefore };

function offersResume(seconds: number, timeline: WatchTimeline): boolean {
  const resumeFrom = (timeline.durationSeconds ?? 0) * RESUME_FROM_FRACTION;
  return seconds > 0 && seconds >= resumeFrom && !reachesWatched(seconds, timeline);
}

export function unitWatch(stored: StoredWatch | null, timeline: WatchTimeline): UnitWatch {
  const { positionSeconds, watched } = stored ?? markedAs(false);
  return { watched, resumeSeconds: offersResume(positionSeconds, timeline) ? positionSeconds : null };
}
