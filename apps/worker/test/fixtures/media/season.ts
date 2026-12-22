export const THEME_SECONDS = 20;

export const SEASON = [
  { number: 1, openingAt: 3, endingAt: 132 },
  { number: 2, openingAt: 9, endingAt: 126 },
  { number: 3, openingAt: 17.5, endingAt: 137 },
] as const;

export type SeasonEpisode = (typeof SEASON)[number];
