import { useFeatures } from '~/lib/features';
import { forgetLastViewer } from '~/lib/lastViewer';
import { downloadsHere } from '~/lib/offline/here';

async function keepAppOnPhone(isReached: Readonly<Ref<boolean>>): Promise<void> {
  const registration = await navigator.serviceWorker.register('/sw.js');
  const lookForNewRelease = () => registration.update().catch((error: unknown) => console.warn('Looking for a new release failed', error));
  watch(isReached, (reached) => reached && void lookForNewRelease());
}

export default defineNuxtPlugin(({ hooks }) => {
  if (!useFeatures().offlineDownloads) return forgetLastViewer();
  useHead({ meta: [{ name: 'apple-mobile-web-app-capable', content: 'yes' }] });
  if (!downloadsHere() || !('serviceWorker' in navigator)) return;
  useHead({ link: [{ rel: 'manifest', href: '/manifest.webmanifest' }] });
  if (import.meta.dev) return;
  const isReached = useServerReach();
  hooks.hookOnce('app:suspense:resolve', () => {
    keepAppOnPhone(isReached).catch((error: unknown) => console.warn('omnarr can only open with a connection', error));
  });
});
