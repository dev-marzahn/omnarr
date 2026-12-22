import type { OfferResult } from '~/lib/offline/downloads';
import type { UnitId } from '~/lib/offline/record';
import { offerViewOf } from '~/lib/offlineLooks';

type DownloadOfUnit = { unitId: UnitId; playable: boolean; offerWanted: boolean };

export function useUnitDownload(unit: () => DownloadOfUnit) {
  const actions = useOfflineActions();
  const isStarting = computed(() => actions.isStarting(unit().unitId));
  const view = computed(() => {
    if (isStarting.value) return undefined;
    const { unitId, playable } = unit();
    const shown = actions.viewFor(unitId);
    return shown?.state === 'cleared' && !playable ? undefined : shown;
  });
  const canDownload = computed(() => unit().playable && (!view.value || view.value.state === 'cleared'));

  const answer = shallowRef<OfferResult>();
  watch(
    () => (canDownload.value && unit().offerWanted && !isStarting.value ? unit().unitId : undefined),
    async (unitId) => {
      if (unitId === undefined) return;
      const latest = await actions.offer(unitId).catch(() => undefined);
      if (unitId === unit().unitId) answer.value = latest;
    },
    { immediate: true },
  );

  return { view, canDownload, isStarting, offer: computed(() => offerViewOf(answer.value)), actions };
}
