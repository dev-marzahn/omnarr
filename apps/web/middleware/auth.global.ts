import { api } from '@omnarr/backend/api';

import { type LastViewer, readLastViewer, rememberViewer } from '~/lib/lastViewer';
import { downloadsHere } from '~/lib/offline/here';
import { createRouteInputs, type Inputs, type RouteInputs, sessionRole } from '~/lib/routeInputs';
import { offlineRouteFor, offlineStartPage, routeFor } from '~/lib/routing';
import { isSetupPath, isTvPath, SIGN_IN_PATH } from '~/lib/shells';
import { resolveTvLaunch, tvSessionEndedTarget } from '~/lib/tvLaunch';

let inputs: RouteInputs | undefined;

function routeInputs(): RouteInputs {
  const { $auth, $convex, hooks } = useNuxtApp();
  return (inputs ??= createRouteInputs(
    {
      fetch: async (signal) => sessionRole(await sessionUser(signal)),
      onChange: (listener) => {
        $auth.$store.listen('$sessionSignal', listener);
        // Better Auth's session store answers without a session: a sign-out in another tab (it
        // refetches on that tab's broadcast), or one the server ended.
        const onSessionAnswer = (value: { data: unknown; error: unknown; isPending: boolean }) => {
          if (!value.isPending && !value.error && !value.data) listener();
        };
        hooks.hookOnce('app:suspense:resolve', () => void $auth.$store.atoms.session!.listen(onSessionAnswer));
      },
    },
    { subscribe: (onValue, onError) => $convex.onUpdate(api.api.setup.state, {}, onValue, onError) },
  ));
}

async function sessionUser(signal?: AbortSignal) {
  const { $auth } = useNuxtApp();
  const { data, error } = await $auth.getSession({ fetchOptions: { signal } });
  if (error) throw new Error(error.message ?? 'getSession failed');
  const signedOutMeanwhile = !$auth.getCookie().includes('session_token');
  if (data && downloadsHere() && !signedOutMeanwhile) rememberViewer(data.user.id);
  return data?.user;
}

async function keptOnPhone(lastViewer: LastViewer): Promise<{ page: string } | undefined> {
  const canStart = lastViewer.signedOut || (await useOffline().hasDownloads());
  return canStart ? { page: offlineStartPage(lastViewer) } : undefined;
}

function beforeNextTry() {
  const { $convex, $serverStart } = useNuxtApp();
  if ($serverStart.isFromPhone()) return $convex.untilConnected();
  $convex.reconnect();
  routeInputs().resubscribe();
}

export default defineNuxtRouteMiddleware(async (to, from) => {
  const tv = syncTvMode(to.query, to.path);
  const source = routeInputs();
  // Taken before the first await, while the Nuxt context is still set.
  const router = useRouter();
  const { $convex, $serverStart } = useNuxtApp();
  const isReached = useServerReach();
  const lastViewer = !tv && downloadsHere() ? readLastViewer() : undefined;
  if (lastViewer && !isReached.value && ($serverStart.isFromPhone() || $serverStart.isOpen())) {
    const offlineTarget = offlineRouteFor(lastViewer, to.path);
    return offlineTarget && navigateTo(offlineTarget, { replace: true });
  }
  const hasDeviceToken = tv && useDeviceStore().getToken() !== null;
  const fresh = to.path === SIGN_IN_PATH || isSetupPath(to.path) || isTvPath(from.path);

  const redirectTarget = async ({ state, role }: Inputs, signal?: AbortSignal): Promise<string | undefined> => {
    const target = routeFor(state, role, to.path, to.fullPath, { tv, hasDeviceToken });
    if (target && target !== to.path) return target;
    if (!tv || !state.adminExists) return undefined;
    return resolveTvLaunch(to.path, role, {
      store: useDeviceStore(),
      getActiveViewerId: async () => (await sessionUser(signal))?.id ?? null,
      listViewers: (deviceToken) => $convex.query(api.devices.viewers.listViewers, { deviceToken }),
      switchViewer: (deviceToken, viewerId) => $convex.mutation(api.devices.viewers.switchViewer, { deviceToken, viewerId }),
      exchangeSession: (oneTimeToken) => exchangeDeviceSession(oneTimeToken, signal),
    });
  };
  const askServer = async (signal?: AbortSignal) => {
    const answered = await source.read({ fresh, signal });
    signal?.throwIfAborted();
    return { answered, target: await redirectTarget(answered, signal) };
  };
  const signInTarget = (error: unknown) => {
    console.warn('Checking the session failed', error);
    if (tv) return tvSessionEndedTarget(null, hasDeviceToken, to.path);
    return to.path === SIGN_IN_PATH ? undefined : SIGN_IN_PATH;
  };

  const moveOn = (next: Inputs | undefined) => {
    if (!next) return;
    const currentRoute = router.currentRoute.value;
    if (tv) {
      const store = useDeviceStore();
      const endedTarget = tvSessionEndedTarget(next.role, store.getToken() !== null, currentRoute.path);
      if (endedTarget && endedTarget !== currentRoute.path) {
        store.resetLaunched();
        void router.replace(endedTarget);
        return;
      }
    }
    const target = routeFor(next.state, next.role, currentRoute.path, currentRoute.fullPath, {
      tv,
      hasDeviceToken: tv && useDeviceStore().getToken() !== null,
    });
    if (target && target !== currentRoute.path) void router.replace(target);
  };

  const targetWhenOpen = () => askServer().then(({ target }) => target, signInTarget);

  async function targetOnStart(): Promise<string | undefined> {
    const answer = $serverStart.untilAnswered(askServer, beforeNextTry);
    const serverTarget = answer.then(({ target }) => target);
    if (!lastViewer) return serverTarget;
    const first = await $serverStart.firstPage(serverTarget, isReached, () => keptOnPhone(lastViewer));
    if (first.from === 'server') return first.page;
    void answer.then(({ answered }) => moveOn(answered));
    return first.page === to.path ? undefined : first.page;
  }

  const target = await ($serverStart.isOpen() ? targetWhenOpen() : targetOnStart());
  void source.recheck().then(moveOn);
  if (target) return navigateTo(target, { replace: true });
});
