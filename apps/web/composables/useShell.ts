import type { WorkKind } from '@omnarr/contracts';

import { sessionRole } from '~/lib/routeInputs';
import { type LastSeen, type Shell, switchTarget } from '~/lib/shells';
import { resolveUrls, type Urls } from '~/lib/urls';

export function useRole() {
  const { $auth } = useNuxtApp();
  const session = $auth.useSession();
  return computed(() => sessionRole(session.value.data?.user));
}

export const useShellPages = () => useState<LastSeen>('shell-pages', () => ({}));

export function useShellSwitch(to: Shell) {
  const lastSeen = useShellPages();
  return computed(() => switchTarget(to, lastSeen.value));
}

/** Set by the Work and item pages once they know their Work's kind; cleared when they unmount. */
export function usePageWorkKind(kind?: MaybeRefOrGetter<WorkKind | undefined>) {
  const state = useState<WorkKind | undefined>('page-work-kind', () => undefined);
  if (kind !== undefined) {
    watch(
      () => toValue(kind),
      (value) => {
        state.value = value;
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      state.value = undefined;
    });
  }
  return state;
}

/** The Convex, auth and Jellyfin URLs this browser uses: configured, or this page's hostname with each port. */
export function useUrls(): Urls {
  const config = useRuntimeConfig().public;
  return resolveUrls(
    {
      convexUrl: config.convexUrl,
      convexSiteUrl: config.convexSiteUrl,
      jellyfinPublicUrl: config.jellyfinPublicUrl,
      streamUrl: config.streamUrl,
      convexPort: String(config.convexPort),
      convexSitePort: String(config.convexSitePort),
      jellyfinPort: String(config.jellyfinPort),
      streamPort: String(config.streamPort),
    },
    window.location,
  );
}

/** `OMNARR_JELLYFIN_URL` when set, otherwise this browser's hostname with Jellyfin's port. */
export function useJellyfinAddress() {
  const urls = useUrls();
  return computed(() => urls.jellyfin);
}
