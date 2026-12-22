import type { OfflineDownload, OfflineRefusal, OfflineUsage } from './offline/downloads';
import type { OfflineSupport } from './offline/support';
import { ASK_THE_ADMIN, othersUse } from './offlineLooks';
import { sizeOf } from './sizes';

type DialogButton = { label: string; color: 'neutral' | 'error'; confirms: boolean };
type DialogStep = { icon: string; label: string; hint?: string };

export type OfflineDialog = { title: string; text: string; steps?: DialogStep[]; buttons: DialogButton[] };

const confirms = (label: string, color: DialogButton['color'] = 'neutral'): DialogButton => ({ label, color, confirms: true });
const dismisses = (label: string): DialogButton => ({ label, color: 'neutral', confirms: false });

const STOP: OfflineDialog = {
  title: 'Stop this download?',
  text: "What's downloaded so far is deleted.",
  buttons: [confirms('Stop download', 'error'), dismisses('Keep downloading')],
};

const REMOVE: OfflineDialog = {
  title: 'Remove from this phone?',
  text: 'You need a connection to download it again.',
  buttons: [confirms('Remove', 'error'), dismisses('Keep it')],
};

export function leaveDialog({ status, storedBytes }: OfflineDownload): OfflineDialog | undefined {
  if (status.name === 'finished') return REMOVE;
  return status.name !== 'cleared' && storedBytes > 0 ? STOP : undefined;
}

export const UNSUPPORTED: Record<Exclude<OfflineSupport, 'supported'>, OfflineDialog> = {
  needsHttps: {
    title: "Downloading needs omnarr's secure address",
    text: "That's the one that starts with https. Ask whoever runs your omnarr for it.",
    buttons: [dismisses('OK')],
  },
  noStorage: {
    title: "This browser can't store videos",
    text: 'Update it, or use Chrome on Android or Safari on iPhone.',
    buttons: [dismisses('OK')],
  },
};

export const HOME_SCREEN: OfflineDialog = {
  title: 'Download from your Home Screen instead',
  text: "In this tab, your iPhone deletes downloads if you don't use omnarr here for seven days.",
  steps: [
    { icon: 'i-lucide-share', label: 'Tap Share', hint: "Can't see it? Open the browser's ··· menu first." },
    { icon: 'i-lucide-square-plus', label: 'Tap Add to Home Screen' },
    { icon: 'i-lucide-play', label: 'Open omnarr there, sign in, and download there' },
  ],
  buttons: [dismisses('Not now'), confirms('Download here anyway')],
};

export function noSpaceDialog(needsBytes: number | undefined, usage: OfflineUsage, inList: boolean): OfflineDialog {
  const hasOwn = usage.ownBytes > 0;
  return {
    title: 'Not enough space on this phone',
    text: [
      ...(needsBytes ? [`This download needs ${sizeOf(needsBytes)}.`] : []),
      ...(hasOwn ? [`Yours already use ${sizeOf(usage.ownBytes)}.`] : []),
      ...othersUse(usage),
    ].join(' '),
    buttons: [...(hasOwn && !inList ? [confirms("See what's on this phone")] : []), dismisses('Close')],
  };
}

export type StartFailure = Exclude<OfflineRefusal, 'needsHttps' | 'noStorage' | 'noSpace'> | 'failed';

export const WHY_NOT_STARTED: Record<StartFailure, string> = {
  noConnection: 'Check your connection and try again.',
  gone: "This isn't on the server anymore.",
  notSetUp: ASK_THE_ADMIN,
  cantPlay: "This phone can't play this file.",
  failed: 'Try again.',
};
