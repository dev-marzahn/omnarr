import type { Markers, WorkKind } from '@omnarr/contracts';

export type MarkerKind = keyof Markers;

export type Window = { startSeconds: number; lengthSeconds: number };

export const SHORTEST_MARKER_SECONDS = 15;
export const LONGEST_MARKER_SECONDS: Readonly<Record<MarkerKind, number>> = { intro: 150, credits: 450 };
const LONGEST_FILM_CREDITS_SECONDS = 900;

const SEARCHED_SHARE = 0.25;
const LONGEST_INTRO_WINDOW_SECONDS = 600;

const introWindow = (durationSeconds: number): Window => ({
  startSeconds: 0,
  lengthSeconds: Math.min(durationSeconds * SEARCHED_SHARE, LONGEST_INTRO_WINDOW_SECONDS),
});

function creditsWindow(durationSeconds: number): Window {
  const lengthSeconds = Math.min(durationSeconds * SEARCHED_SHARE, LONGEST_MARKER_SECONDS.credits);
  return { startSeconds: durationSeconds - lengthSeconds, lengthSeconds };
}

export const SEARCH_WINDOW: Readonly<Record<MarkerKind, (durationSeconds: number) => Window>> = { intro: introWindow, credits: creditsWindow };

export type CreditsRule = { earliestStartSeconds: number; longestSeconds: number };

export const creditsRule = (workKind: WorkKind, durationSeconds: number): CreditsRule =>
  workKind === 'movie'
    ? { earliestStartSeconds: durationSeconds * (1 - SEARCHED_SHARE), longestSeconds: LONGEST_FILM_CREDITS_SECONDS }
    : { earliestStartSeconds: creditsWindow(durationSeconds).startSeconds, longestSeconds: LONGEST_MARKER_SECONDS.credits };
