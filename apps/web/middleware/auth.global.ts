import { api } from '@omnarr/backend/api';

import { createRouteInputs, type RouteInputs, sessionRole } from '~/lib/routeInputs';
import { routeFor } from '~/lib/routing';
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
  const { data, error } = await useNuxtApp().$auth.getSession({ fetchOptions: { signal } });
  if (error) throw new Error(error.message ?? 'getSession failed');
  return data?.user;
}

function reconnect() {
  useNuxtApp().$convex.reconnect();
  routeInputs().resubscribe();
}

export default defineNuxtRouteMiddleware(async (to, from) => {
  const tv = syncTvMode(to.query, to.path);
  const source = routeInputs();
  // Taken before the first await, while the Nuxt context is still set.
  const router = useRouter();
  const { $convex, $serverStart } = useNuxtApp();
  const hasDeviceToken = tv && useDeviceStore().getToken() !== null;
  const fresh = to.path === SIGN_IN_PATH || isSetupPath(to.path) || isTvPath(from.path);

  const redirectTarget = async (signal?: AbortSignal): Promise<string | undefined> => {
    const { state, role } = await source.read({ fresh, signal });
    signal?.throwIfAborted();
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
  const signInTarget = (error: unknown) => {
    console.warn('Checking the session failed', error);
    if (tv) return tvSessionEndedTarget(null, hasDeviceToken, to.path);
    return to.path === SIGN_IN_PATH ? undefined : SIGN_IN_PATH;
  };

  const target = await ($serverStart.isOpen() ? redirectTarget().catch(signInTarget) : $serverStart.untilAnswered(redirectTarget, reconnect));
  // A session the server ended moves this page on once the check answers, without holding up this click.
  void source.recheck().then((next) => {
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
  });
  if (target) return navigateTo(target, { replace: true });
});
