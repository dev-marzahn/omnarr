import { downloadsHere } from '~/lib/offline/here';
import { askForSessionOnceReached } from '~/lib/sessionOnceReached';

export default defineNuxtPlugin(() => {
  if (!downloadsHere()) return;
  askForSessionOnceReached(useNuxtApp().$auth.useSession(), useServerReach());
});
