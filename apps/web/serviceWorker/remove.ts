import { removeKeptApps } from './keptApp';
import { scope } from './scope';

scope.addEventListener('activate', (event) => event.waitUntil(Promise.all([removeKeptApps(caches), scope.registration.unregister()])));
