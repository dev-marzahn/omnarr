import { featuresOf } from '../../lib/features';

export default defineEventHandler((event) => {
  const { offlineDownloads } = featuresOf(useRuntimeConfig(event).public);
  setResponseHeaders(event, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
  return useStorage('assets:serviceWorker').getItem<string>(offlineDownloads ? 'keep.js' : 'remove.js');
});
