import { heightLabel, languageName } from '@omnarr/contracts';

import type { OfferResult, OfflineDownload, OfflineStatus, OfflineUsage } from './offline/downloads';
import type { StopReason } from './offline/record';
import { doneOf, sizeOf } from './sizes';

export type DownloadState = Exclude<OfflineStatus['name'], 'stopped'> | 'interrupted' | 'notSetUp' | 'deleted' | 'didntStart' | 'gone' | 'cantPlay';

const STOPPED_AS: Record<StopReason, DownloadState> = {
  noSpaceToStart: 'didntStart',
  ranOutOfSpace: 'deleted',
  cantPlay: 'cantPlay',
  gone: 'gone',
  notSetUp: 'notSetUp',
  failed: 'interrupted',
};

export type Leaving = 'cancel' | 'remove' | 'clear';

export const LEAVE_WORDS: Record<Leaving, string> = { cancel: 'Cancel', remove: 'Remove', clear: 'OK' };

type Look = {
  icon: string;
  words: string;
  failed: boolean;
  leaving: Leaving;
  canRetry: boolean;
  lacksSpace: boolean;
};

const GOING = { failed: false, leaving: 'cancel', canRetry: false, lacksSpace: false } as const;
const FAILED = { icon: 'i-lucide-circle-alert', failed: true, leaving: 'cancel', canRetry: true, lacksSpace: false } as const;
const NOT_DOWNLOADABLE = { ...FAILED, words: "Can't be downloaded", leaving: 'clear', canRetry: false } as const;

const LOOKS: Record<DownloadState, Look> = {
  downloading: { ...GOING, icon: 'i-lucide-download', words: 'Downloading' },
  waiting: { ...GOING, icon: 'i-lucide-clock', words: 'Waiting' },
  noConnection: { ...GOING, icon: 'i-lucide-wifi-off', words: 'Waiting for a connection' },
  finished: { ...GOING, icon: 'i-lucide-smartphone', words: 'On this phone', leaving: 'remove' },
  cleared: { ...FAILED, words: 'Your phone deleted this', leaving: 'remove', canRetry: false },
  interrupted: { ...FAILED, words: 'Download stopped' },
  notSetUp: { ...FAILED, words: 'Download stopped' },
  deleted: { ...FAILED, words: 'Download deleted', lacksSpace: true },
  didntStart: { ...FAILED, words: "Download didn't start", lacksSpace: true },
  gone: NOT_DOWNLOADABLE,
  cantPlay: NOT_DOWNLOADABLE,
};

export type DownloadView = Look & {
  state: DownloadState;
  percent?: number;
  bar?: { percent: number; dimmed: boolean };
  line: string;
  listLine: string;
  needs: string;
};

const stateOf = ({ status }: OfflineDownload): DownloadState => (status.name === 'stopped' ? STOPPED_AS[status.reason] : status.name);

const heightAndSize = (heightClass: number, bytes: number): string => (bytes > 0 ? `${heightLabel(heightClass)} · ${sizeOf(bytes)}` : heightLabel(heightClass));

const factsOf = ({ heightClass, totalBytes }: OfflineDownload): string => heightAndSize(heightClass, totalBytes);

const storedLineOf = ({ heightClass, storedBytes, totalBytes }: OfflineDownload): string =>
  totalBytes > 0 ? `${doneOf(storedBytes, totalBytes)} · ${heightLabel(heightClass)}` : heightLabel(heightClass);

const percentOf = ({ storedBytes, totalBytes }: OfflineDownload): number | undefined =>
  totalBytes > 0 ? Math.min(99, Math.floor((storedBytes / totalBytes) * 100)) : undefined;

const needsOf = (bytes: number): string => `It needs ${sizeOf(bytes)}`;

export const othersUse = ({ othersBytes }: OfflineUsage): string[] =>
  othersBytes > 0 ? [`What other people saved on this phone uses ${sizeOf(othersBytes)}.`] : [];

export const ASK_THE_ADMIN = "Ask the admin to finish setting up omnarr's Player.";

function lineOf(state: DownloadState, download: OfflineDownload, usage: OfflineUsage): string {
  const { totalBytes, storedBytes, startedOver } = download;
  const percent = percentOf(download);
  const facts = factsOf(download);
  const kept = storedBytes > 0 && percent !== undefined ? `${percent}% is on this phone.` : undefined;
  const outOfSpace = (what: string) => [what, `${needsOf(totalBytes)}.`, ...othersUse(usage)].join(' ');
  switch (state) {
    case 'downloading':
      return startedOver ? 'The file changed on the server, so this download started over.' : storedLineOf(download);
    case 'waiting':
      return 'Starts when the download before it is done.';
    case 'noConnection':
      return kept ? `${kept} The rest follows by itself.` : facts;
    case 'interrupted':
      return kept ? `${kept} Try again carries on from there.` : facts;
    case 'notSetUp':
      return kept ? `${kept} ${ASK_THE_ADMIN}` : ASK_THE_ADMIN;
    case 'finished':
    case 'cleared':
      return facts;
    case 'deleted':
      return outOfSpace('This phone ran out of space, so the download was deleted.');
    case 'didntStart':
      return outOfSpace("There isn't enough space on this phone.");
    case 'gone':
      return "This isn't on the server anymore.";
    case 'cantPlay':
      return "This phone can't play this file.";
  }
}

function listLineOf(state: DownloadState, download: OfflineDownload, usage: OfflineUsage): string {
  switch (state) {
    case 'waiting':
      return factsOf(download);
    case 'noConnection':
    case 'interrupted':
      return download.storedBytes > 0 ? storedLineOf(download) : factsOf(download);
    default:
      return lineOf(state, download, usage);
  }
}

const CUT_OFF: ReadonlySet<DownloadState> = new Set(['noConnection', 'interrupted', 'notSetUp']);

function barOf(state: DownloadState, download: OfflineDownload): DownloadView['bar'] {
  const percent = percentOf(download);
  if (percent === undefined) return undefined;
  if (state === 'downloading') return { percent, dimmed: false };
  return CUT_OFF.has(state) && download.storedBytes > 0 ? { percent, dimmed: true } : undefined;
}

export function viewOf(download: OfflineDownload, usage: OfflineUsage): DownloadView {
  const state = stateOf(download);
  return {
    ...LOOKS[state],
    state,
    percent: state === 'downloading' ? percentOf(download) : undefined,
    bar: barOf(state, download),
    line: lineOf(state, download, usage),
    listLine: listLineOf(state, download, usage),
    needs: needsOf(download.totalBytes),
  };
}

export type OfferView = { canPlay: boolean; size?: string; otherAudio?: string };

export function offerViewOf(answer: OfferResult | undefined): OfferView {
  if (!answer) return { canPlay: true };
  if ('refused' in answer) return { canPlay: answer.refused !== 'cantPlay' };
  const { heightClass, sizeBytes, otherAudio } = answer.offer;
  return { canPlay: true, size: heightAndSize(heightClass, sizeBytes), otherAudio: otherAudio && languageName(otherAudio) };
}

export type RowAction = { does: 'download' | 'retry' | 'leave'; label: string; icon: string; description?: string; disabled?: boolean };

const LEAVE_IN_ROW: Record<Leaving, RowAction> = {
  cancel: { does: 'leave', label: 'Cancel download', icon: 'i-lucide-x' },
  remove: { does: 'leave', label: 'Remove from this phone', icon: 'i-lucide-trash-2' },
  clear: { does: 'leave', label: 'Clear this message', icon: 'i-lucide-x' },
};

function downloadInRow({ canPlay, size, otherAudio }: OfferView, isStarting: boolean): RowAction {
  const download = { does: 'download', label: 'Download', icon: 'i-lucide-download' } as const;
  if (!canPlay) return { ...download, description: "This phone can't play this file", disabled: true };
  return { ...download, description: size && otherAudio ? `${size} · ${otherAudio} audio` : size, disabled: isStarting };
}

export type RowLine = { icon: string; words: string; percent?: number; tone: 'default' | 'muted' | 'error'; spins: boolean };

export const STARTING: RowLine = { icon: 'i-lucide-loader-circle', words: 'Starting…', tone: 'muted', spins: true };

export function rowLine(view: DownloadView | undefined, isStarting: boolean): RowLine | undefined {
  if (isStarting) return STARTING;
  if (!view) return undefined;
  const { icon, words, percent, failed, state } = view;
  return { icon, words, percent, tone: failed && state !== 'cleared' ? 'error' : 'muted', spins: false };
}

export const listState = ({ icon, words, percent, failed }: DownloadView): RowLine => ({
  icon,
  words,
  percent,
  tone: failed ? 'error' : 'default',
  spins: false,
});

export function rowActions(view: DownloadView | undefined, offer: OfferView, isStarting: boolean): RowAction[] {
  if (!view || view.state === 'cleared') return [downloadInRow(offer, isStarting)];
  const retry: RowAction = { does: 'retry', label: 'Try again', icon: 'i-lucide-refresh-cw', description: view.lacksSpace ? view.needs : undefined };
  return [...(view.canRetry ? [retry] : []), LEAVE_IN_ROW[view.leaving]];
}
