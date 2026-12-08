import { api } from '@omnarr/backend/api';

import { createRouteInputs, type RouteInputs, sessionRole } from '~/lib/routeInputs';
import { routeFor } from '~/lib/routing';
import { isTvPath } from '~/lib/shells';
import { resolveTvLaunch, TV_CODE_PATH, tvSessionEndedTarget } from '~/lib/tvLaunch';

let inputs: RouteInputs | undefined;

function routeInputs(): RouteInputs {
  const { $auth, $convex } = useNuxtApp();
  return (inputs ??= createRouteInputs(
    {
      fetch: async () => {
        const { data, error } = await $auth.getSession();
        if (error) throw new Error(error.message ?? 'getSession failed');
        return sessionRole(data?.user);
      },
      onChange: (listener) => {
        $auth.$store.listen('$sessionSignal', listener);
        // Better Auth's session store answers without a session: a sign-out in another tab (it
        // refetches on that tab's broadcast), or one the server ended.
        $auth.$store.atoms.session!.listen((value: { data: unknown; error: unknown; isPending: boolean }) => {
          if (!value.isPending && !value.error && !value.data) listener();
        });
      },
    },
    { subscribe: (onValue, onError) => $convex.onUpdate(api.api.setup.state, {}, onValue, onError) },
  ));
}

export default defineNuxtRouteMiddleware(async (to, from) => {
  const tv = syncTvMode(to.query, to.path);
  const source = routeInputs();
  // Taken before the first await, while the Nuxt context is still set.
  const router = useRouter();
  const hasDeviceToken = tv && useDeviceStore().getToken() !== null;
  let current;
  try {
    current = await source.read({
      fresh: to.path === '/login' || to.path === '/setup' || to.path.startsWith('/setup/') || isTvPath(from.path),
    });
  } catch {
    if (tv) return to.path === TV_CODE_PATH ? undefined : navigateTo(TV_CODE_PATH);
    // The backend doesn't answer: only the sign-in page, which says so when signing in fails.
    return to.path === '/login' ? undefined : navigateTo('/login');
  }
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
  const target = routeFor(current.state, current.role, to.path, to.fullPath, { tv, hasDeviceToken });
  if (target && target !== to.path) return navigateTo(target, { replace: true });
  if (tv && current.state.adminExists) {
    const { $auth, $convex } = useNuxtApp();
    const tvTarget = await resolveTvLaunch(to.path, current.role, {
      store: useDeviceStore(),
      getActiveViewerId: async () => (await $auth.getSession()).data?.user?.id ?? null,
      listViewers: (deviceToken) => $convex.query(api.devices.viewers.listViewers, { deviceToken }),
      switchViewer: (deviceToken, viewerId) => $convex.mutation(api.devices.viewers.switchViewer, { deviceToken, viewerId }),
      exchangeSession: exchangeDeviceSession,
    });
    if (tvTarget && tvTarget !== to.path) return navigateTo(tvTarget, { replace: true });
  }
});
