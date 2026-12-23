import { downloadsHere } from '~/lib/offline/here';

export default defineNuxtPlugin(() => {
  if (downloadsHere()) useOfflineWatch();
});
