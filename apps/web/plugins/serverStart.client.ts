import { h, render } from 'vue';

import { ServerStartScreen } from '#components';
import { createServerStart } from '~/lib/serverStart';
import { waitedForPageMs } from '~/lib/waitForPage';

export default defineNuxtPlugin((nuxtApp) => {
  const serverStart = createServerStart(waitedForPageMs());
  const host = document.body.appendChild(document.createElement('div'));
  const screen = h(ServerStartScreen, { start: serverStart });
  screen.appContext = nuxtApp.vueApp._context;
  render(screen, host);
  nuxtApp.hooks.hookOnce('app:suspense:resolve', () => {
    serverStart.open();
    render(null, host);
    host.remove();
  });
  return { provide: { serverStart } };
});
