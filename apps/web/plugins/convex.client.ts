// One ConvexClient for the app, authenticated with a JWT the Better Auth
// session issues. Convex calls the token fetcher again when the token expires,
// and connectConvexAuth hands it a new one whenever the session changes.
import { ConvexClient } from 'convex/browser';

import { useUrls } from '~/composables/useShell';
import { makeAuthClient } from '~/lib/authClient';
import { connectConvexAuth, type SessionAuth } from '~/lib/convexAuth';
import { createConvexConnection } from '~/lib/convexConnection';
import { rememberSignOut } from '~/lib/lastViewer';
import { downloadsHere } from '~/lib/offline/here';

export default defineNuxtPlugin(() => {
  // Read at the web container's start, or built from this page's address.
  const urls = useUrls();
  const auth = makeAuthClient(urls.convexSite, () => {
    if (downloadsHere()) rememberSignOut();
  });
  const convex = createConvexConnection(() => new ConvexClient(urls.convex, { unsavedChangesWarning: false }));
  window.addEventListener('beforeunload', (event) => {
    if (convex.connectionState().hasInflightRequests) event.preventDefault();
  });
  connectConvexAuth(convex, auth as unknown as SessionAuth);
  return { provide: { auth, convex } };
});
