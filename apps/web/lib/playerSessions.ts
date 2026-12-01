import { computed, type ComputedRef, type Ref, shallowReactive, watch } from 'vue';

import { FIRST_PLAY, type PlayOn } from './playerSession';

export type PlayFrom<Unit extends string = string> = { unitId: Unit; startAt: number };

type FollowedSession = { start: () => Promise<unknown>; stop: () => void; playOn: () => PlayOn };

export function followedSessions<Unit extends string, Session extends FollowedSession>(
  from: Readonly<Ref<PlayFrom<Unit>>>,
  sessionFor: (from: PlayFrom<Unit>, playOn: PlayOn) => Session,
): ComputedRef<Session> {
  const playing = shallowReactive({ session: sessionFor(from.value, FIRST_PLAY) });
  watch(
    () => from.value.unitId,
    () => {
      const finished = playing.session;
      finished.stop();
      playing.session = sessionFor(from.value, finished.playOn());
      void playing.session.start();
    },
  );
  return computed(() => playing.session);
}
