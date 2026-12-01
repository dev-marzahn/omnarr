import { compare, heightClass, heightLabel, type ProbeSummary, type RungHeight, rungTarget } from '@omnarr/contracts';

import { durationMismatch, outputCheckFailed, streamsOf } from './prepare.ts';

export function rungMismatch(sourceProbe: ProbeSummary, rungProbe: ProbeSummary, height: RungHeight): string | undefined {
  const video = rungProbe.streams.find((stream) => stream.kind === 'video');
  if (!video) return 'it has no video stream';
  if (heightClass(video) !== height) return `its frame is ${heightLabel(heightClass(video))}, not ${heightLabel(height)}`;
  const audioWanted = Math.min(streamsOf(sourceProbe, 'audio'), 1);
  if (streamsOf(rungProbe, 'audio') !== audioWanted) return `it has ${streamsOf(rungProbe, 'audio')} audio streams, not ${audioWanted}`;
  const { fits, steps } = compare(rungProbe, rungTarget(height));
  if (!fits) return `it doesn't fit the ${heightLabel(height)} Rung (${steps.join(', ')})`;
  return durationMismatch(sourceProbe, rungProbe);
}

export function checkRung(sourceProbe: ProbeSummary, rungProbe: ProbeSummary, height: RungHeight): void {
  const mismatch = rungMismatch(sourceProbe, rungProbe, height);
  if (mismatch) throw outputCheckFailed(mismatch);
}
