import { useShellPages } from '~/composables/useShell';
import { afterNavigation } from '~/lib/shells';

export default defineNuxtPlugin(() => {
  const lastSeen = useShellPages();
  useRouter().afterEach((to, _from, failure) => {
    lastSeen.value = afterNavigation(lastSeen.value, to, failure);
  });
});
