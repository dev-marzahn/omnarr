import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';

import { browserSettledHeight, decodesHere } from '~/lib/playerDevice';
import { playerSession } from '~/lib/playerSession';
import { streamFileUrl } from '~/lib/urls';

export function usePlayer(unitId: Id<'units'>, startAt: number, video: Readonly<Ref<HTMLVideoElement | null>>) {
  const play = useMutation(api.api.player.play);
  const savePosition = useMutation(api.api.player.savePosition);
  const { stream } = useUrls();
  const session = playerSession(startAt, {
    play: () => leaveOnSignOut(() => play({ unitId })),
    savePosition: (seconds) => leaveOnSignOut(() => savePosition({ unitId, seconds })),
    streamUrl: (url) => streamFileUrl(url, stream),
    decodes: decodesHere,
    settledHeight: browserSettledHeight,
  });

  watch(video, (element, _previous, onCleanup) => {
    if (element) onCleanup(session.attach(element));
  });

  function saveOnHide() {
    if (document.visibilityState === 'hidden') void session.save();
  }
  const saveOnLeave = () => void session.save();

  onMounted(() => {
    document.addEventListener('visibilitychange', saveOnHide);
    window.addEventListener('pagehide', saveOnLeave);
    void session.start();
  });
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', saveOnHide);
    window.removeEventListener('pagehide', saveOnLeave);
    session.stop();
  });

  return session;
}
