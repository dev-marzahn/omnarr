import type { Marker, Markers } from '@omnarr/contracts';
import { computed, type UnwrapNestedRefs } from 'vue';

import type { PlayerSession } from './playerSession';
import type { PlayOn } from './playOn';

type StretchName = keyof Markers;
type Stretch = { name: StretchName; marker: Marker };

export type Skip = { name: StretchName; label: string; endSeconds: number };
export type ScrubMark = { name: StretchName; from: number; to: number; opensLine: boolean; closesLine: boolean };

const LABELS: Record<StretchName, string> = { intro: 'Skip intro', credits: 'Skip credits' };
const STRETCH_NAMES: readonly StretchName[] = ['intro', 'credits'];
const SEEK_ROUNDING_SECONDS = 0.1;
const LINE_END_SLACK_SECONDS = 1;

const stretchesOf = (markers: Markers): Stretch[] =>
  STRETCH_NAMES.flatMap((name) => {
    const marker = markers[name];
    return marker ? [{ name, marker }] : [];
  });

export function skipAt(markers: Markers, seconds: number): Skip | undefined {
  const inside = stretchesOf(markers).find(({ marker }) => marker.startSeconds <= seconds && seconds < marker.endSeconds - SEEK_ROUNDING_SECONDS);
  return inside && { name: inside.name, label: LABELS[inside.name], endSeconds: inside.marker.endSeconds };
}

export const scrubMarks = (markers: Markers, duration: number): ScrubMark[] =>
  stretchesOf(markers)
    .filter(({ marker }) => marker.startSeconds < duration)
    .map(({ name, marker }) => ({
      name,
      from: marker.startSeconds / duration,
      to: Math.min(1, marker.endSeconds / duration),
      opensLine: marker.startSeconds < LINE_END_SLACK_SECONDS,
      closesLine: marker.endSeconds > duration - LINE_END_SLACK_SECONDS,
    }));

type SkippablePlayer = Pick<UnwrapNestedRefs<PlayerSession>, 'screen' | 'heightSwitch' | 'markers' | 'reachedTime' | 'seekTo' | 'finish'>;
type ViewerIs = { seeking: () => boolean; inMenu: () => boolean };

export function skipping(player: () => SkippablePlayer, end: Pick<PlayOn, 'touched'>, viewerIs: ViewerIs) {
  const covered = computed(() => player().screen !== 'playing' || player().heightSwitch !== undefined || viewerIs.inMenu());
  const skip = computed<Skip | undefined>((shown) => {
    if (covered.value) return undefined;
    return viewerIs.seeking() ? shown : skipAt(player().markers, player().reachedTime);
  });

  return {
    covered,
    skip,
    press: () => {
      if (!skip.value) return;
      end.touched();
      if (skip.value.name === 'credits') void player().finish();
      else void player().seekTo(skip.value.endSeconds);
    },
  };
}
