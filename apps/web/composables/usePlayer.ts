import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';

import { isReachable } from '~/lib/convexConnection';
import { downloadsHere } from '~/lib/offline/here';
import type { WatchKeeper } from '~/lib/offline/watch';
import { copySession, type CopyServer } from '~/lib/playerCopy';
import { browserSettledHeight, decodesHere } from '~/lib/playerDevice';
import { fetchRemuxStart, switchesAudioInPlace } from '~/lib/playerRemux';
import { type PlayerLinks, playerSession } from '~/lib/playerSession';
import { followedSessions, type PlayFrom } from '~/lib/playerSessions';
import { streamFileUrl } from '~/lib/urls';

export function usePlayer(from: Readonly<Ref<PlayFrom<Id<'units'>>>>, video: Readonly<Ref<HTMLVideoElement | null>>) {
  const play = useMutation(api.api.player.play);
  const savePosition = useMutation(api.api.player.savePosition);
  const preferences = useQueryOnce(api.api.preferences.get);
  const { $convex } = useNuxtApp();
  const { stream } = useUrls();
  const inPlace = switchesAudioInPlace();
  const phone = downloadsHere() ? { open: useOffline().open, keeper: useOfflineWatch().keeperForWhoIsSignedIn() } : undefined;

  const streamed = (unitId: Id<'units'>): PlayerLinks => ({
    play: () => leaveOnSignOut(() => play({ unitId })),
    savePosition: (seconds) => leaveOnSignOut(() => savePosition({ unitId, seconds })),
    savePositionAsPageCloses: (seconds) => $convex.mutationOutlivingPage(api.api.player.savePosition, { unitId, seconds }),
    streamUrl: (url) => streamFileUrl(url, stream),
    decodes: decodesHere,
    settledHeight: browserSettledHeight,
    remuxStart: fetchRemuxStart,
    switchesAudioInPlace: inPlace,
  });

  function copyServer(unitId: Id<'units'>, { keep, serverHasAllOf }: WatchKeeper): CopyServer {
    const { savePosition: saveOnServer, ...links } = streamed(unitId);
    return {
      ...links,
      keepPosition: (seconds, timeline) => keep(unitId, { seconds }, timeline, () => saveOnServer(seconds)),
      hasAllThatWasKept: () => serverHasAllOf(unitId),
      reachable: () => isReachable($convex),
      preferences: () => leaveOnSignOut(() => preferences({})),
    };
  }

  const current = followedSessions(from, ({ unitId, startAt }, playOn) =>
    phone ? copySession(startAt, copyServer(unitId, phone.keeper), () => phone.open(unitId), playOn) : playerSession(startAt, streamed(unitId), playOn),
  );

  watch([video, current], ([element, session], _previous, onCleanup) => {
    if (element) onCleanup(session.attach(element));
  });

  function saveOnHide() {
    if (document.visibilityState === 'hidden') void current.value.save();
  }
  const saveOnLeave = () => void current.value.saveAsPageCloses();

  onMounted(() => {
    document.addEventListener('visibilitychange', saveOnHide);
    window.addEventListener('pagehide', saveOnLeave);
    void current.value.start();
  });
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', saveOnHide);
    window.removeEventListener('pagehide', saveOnLeave);
    current.value.stop();
  });

  return computed(() => reactive(current.value));
}
