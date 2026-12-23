import { PAGE_WITHIN_MS } from '../serviceWorker/keptApp';

type PageLoad = { sinceOpenedMs: number; fromServiceWorker: boolean };

const thisPageLoad = (): PageLoad => ({
  sinceOpenedMs: performance.now(),
  fromServiceWorker: 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null,
});

export const waitedForPageMs = ({ sinceOpenedMs, fromServiceWorker }: PageLoad = thisPageLoad()): number =>
  fromServiceWorker ? Math.min(sinceOpenedMs, PAGE_WITHIN_MS) : 0;
