import { serverReach } from '~/lib/serverReach';
import { waitedForPageMs } from '~/lib/waitForPage';

let reach: Readonly<Ref<boolean>> | undefined;

export function useServerReach(): Readonly<Ref<boolean>> {
  const { $convex, $serverStart } = useNuxtApp();
  const isAnswering = () => computed(() => $serverStart.isAnswered.value && $convex.isAnswering.value);
  return (reach ??= effectScope(true).run(() => serverReach(isAnswering(), window, waitedForPageMs()))!);
}
