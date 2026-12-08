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

export function useUrls(): Urls {
  const config = useRuntimeConfig().public;
  return resolveUrls(
    {
      convexUrl: config.convexUrl,
      convexSiteUrl: config.convexSiteUrl,
      streamUrl: config.streamUrl,
      convexPort: String(config.convexPort),
      convexSitePort: String(config.convexSitePort),
      streamPort: String(config.streamPort),
    },
    window.location,
  );
}
