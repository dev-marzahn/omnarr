import { api } from '@omnarr/backend/api';
import type { Id } from '@omnarr/backend/dataModel';
import type { PlayerUnitRow } from '@omnarr/contracts';
import type { FunctionArgs, FunctionReference } from 'convex/server';

import { isUnauthorized } from '~/lib/convexErrors';
import { type CalendarDate, localDate } from '~/lib/viewerDates';
import { HOME_BACK, type ViewerBack } from '~/lib/viewerRoutes';

export async function leaveOnSignOut<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    await navigateTo('/login');
    return undefined;
  }
}

export function useViewerQuery<Query extends FunctionReference<'query'>>(query: Query, args: MaybeRefOrGetter<FunctionArgs<Query> | 'skip'>) {
  const result = useQuery(query, args);
  watch(result.error, (error) => {
    if (isUnauthorized(error)) void navigateTo('/login');
  });
  return result;
}

export const useViewerBack = () => useState<ViewerBack>('viewer-back', () => HOME_BACK);

export const useTodayState = () => useState<CalendarDate>('viewer-today', () => localDate(new Date()));

export const useToday = (): Readonly<Ref<CalendarDate>> => readonly(useTodayState());

export function useSetWatched() {
  const setWatched = useMutation(api.api.player.setWatched);
  const toast = useToast();
  return async (unitId: Id<'units'>, watched: boolean) => {
    try {
      await leaveOnSignOut(() => setWatched({ unitId, watched }));
    } catch {
      toast.add({ title: "That couldn't be saved", description: 'Try again.', color: 'error', icon: 'i-lucide-triangle-alert' });
    }
  };
}

export function useWatchedItem() {
  const setWatched = useSetWatched();
  return ({ unitId, watch }: Pick<PlayerUnitRow, 'unitId' | 'watch'>) =>
    watch.watched
      ? { label: 'Mark as unwatched', icon: 'i-lucide-circle', onSelect: () => setWatched(unitId, false) }
      : { label: 'Mark as watched', icon: 'i-lucide-circle-check', onSelect: () => setWatched(unitId, true) };
}
