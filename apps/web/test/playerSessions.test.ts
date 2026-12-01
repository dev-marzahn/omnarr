import { describe, expect, test, vi } from 'vite-plus/test';
import { nextTick, ref } from 'vue';

import { FIRST_PLAY, type PlayOn } from '../lib/playerSession';
import { followedSessions, type PlayFrom } from '../lib/playerSessions';

const PICKED: PlayOn = { choice: 480, held: { audio: 'ja', subtitle: 'off' } };

function sessions() {
  const made: { from: PlayFrom; playOn: PlayOn; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
  const sessionFor = (from: PlayFrom, playOn: PlayOn) => {
    const session = { from, playOn, start: vi.fn(() => Promise.resolve(true)), stop: vi.fn() };
    made.push(session);
    return { ...session, playOn: () => PICKED };
  };
  return { made, sessionFor };
}

describe('the sessions a Player screen plays', () => {
  test('a play opened on its own starts from the Viewer’s own choices', () => {
    const { made, sessionFor } = sessions();
    followedSessions(ref({ unitId: 'e1', startAt: 0 }), sessionFor);
    followedSessions(ref({ unitId: 'e2', startAt: 30 }), sessionFor);
    expect(made.map(({ playOn }) => playOn)).toEqual([FIRST_PLAY, FIRST_PLAY]);
  });

  test('the episode that plays on in the same screen carries the finished play’s choices, and the finished play stops', async () => {
    const { made, sessionFor } = sessions();
    const from = ref({ unitId: 'e1', startAt: 0 });
    const current = followedSessions(from, sessionFor);
    from.value = { unitId: 'e2', startAt: 0 };
    await nextTick();
    expect(made.map(({ from: { unitId }, playOn }) => [unitId, playOn])).toEqual([
      ['e1', FIRST_PLAY],
      ['e2', PICKED],
    ]);
    expect(made[0]!.stop).toHaveBeenCalledOnce();
    expect(made[1]!.start).toHaveBeenCalledOnce();
    expect(current.value.from.unitId).toBe('e2');
  });

  test('a new start point in the same episode keeps its play', async () => {
    const { made, sessionFor } = sessions();
    const from = ref({ unitId: 'e1', startAt: 0 });
    followedSessions(from, sessionFor);
    from.value = { unitId: 'e1', startAt: 90 };
    await nextTick();
    expect(made).toHaveLength(1);
  });
});
