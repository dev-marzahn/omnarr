import type { UnitWatch } from '@omnarr/contracts';
import { computed, type Ref } from 'vue';

import { pause, runWithin } from './offline/timing';
import { reached } from './reached';

type Watched = { watch: UnitWatch };

export type LiveUnit<Unit extends Watched> = {
  data: Readonly<Ref<Unit | null | undefined>>;
  error: Readonly<Ref<Error | undefined>>;
};

const STILL_REACHABLE_EVERY_MS = 500;

export async function partlyWatched<Unit extends Watched>(
  { data, error }: LiveUnit<Unit>,
  isReachable: () => boolean,
  leaving: AbortSignal,
): Promise<Unit | undefined> {
  const isAnswered = computed(() => data.value !== undefined || error.value !== undefined);
  const wait = runWithin(leaving);
  const answer = reached(isAnswered, (answered): answered is true => answered, wait.signal).catch(() => undefined);
  while (!isAnswered.value && isReachable() && !wait.signal.aborted) await Promise.race([answer, pause(STILL_REACHABLE_EVERY_MS, wait.signal)]);
  wait.abort();
  wait.end();
  const unit = data.value;
  return unit && unit.watch.resumeSeconds !== null ? unit : undefined;
}
