import { type Ref, shallowRef, watch } from 'vue';

import type { OfflineDownload } from './offline/downloads';

const PROGRESS_EVERY_MS = 1_000;

type Downloads = readonly OfflineDownload[];

export const isRunning = ({ status }: OfflineDownload): boolean => status.name === 'downloading' || status.name === 'noConnection';

export const isUnfinished = (download: OfflineDownload): boolean => download.status.name === 'waiting' || isRunning(download);

export function withNextInLineRunning(downloads: Downloads): Downloads {
  if (downloads.some(isRunning)) return downloads;
  const next = downloads.find(({ status }) => status.name === 'waiting');
  return downloads.map((download) => (download === next ? { ...download, status: { name: 'downloading' } } : download));
}

const allButProgress = (downloads: Downloads): string => JSON.stringify(downloads.map((download) => ({ ...download, storedBytes: undefined })));

export function steadyDownloads(downloads: Readonly<Ref<Downloads>>): Readonly<Ref<Downloads>> {
  const shown = shallowRef(withNextInLineRunning(downloads.value));
  let progressDue: ReturnType<typeof setTimeout> | undefined;

  function show(): void {
    clearTimeout(progressDue);
    progressDue = undefined;
    shown.value = withNextInLineRunning(downloads.value);
  }

  watch(
    downloads,
    (changed) => {
      if (allButProgress(withNextInLineRunning(changed)) !== allButProgress(shown.value)) show();
      else progressDue ??= setTimeout(show, PROGRESS_EVERY_MS);
    },
    { flush: 'sync' },
  );
  return shown;
}
