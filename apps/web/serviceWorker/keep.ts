import { type AppBuild, keptApp } from './keptApp';
import { scope } from './scope';

declare const APP_BUILD: AppBuild;

const app = keptApp(APP_BUILD, { caches, fetch: (input, init) => fetch(input, init) });

scope.addEventListener('install', (event) => event.waitUntil(app.store()));
scope.addEventListener('activate', (event) => event.waitUntil(app.removeOlder()));
scope.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  if (request.mode === 'navigate') event.respondWith(app.page(request, (work) => event.waitUntil(work)));
  else event.respondWith(app.file(request));
});
