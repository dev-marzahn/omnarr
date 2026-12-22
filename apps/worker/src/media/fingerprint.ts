import { DEFAULT_LIMITS } from '@omnarr/contracts';

import { childOutput } from '../runtime/child.ts';
import { JobFailure } from '../runtime/lease.ts';
import type { Window } from './markerRules.ts';

export type Fingerprint = Uint32Array<ArrayBuffer>;

export const POINT_SECONDS = 1365 / 11025;
const SECONDS_BEFORE_FIRST_POINT = 2.6;
const TOLERATED_LOSS_SECONDS = 2;
const ONLY_FFMPEG_8_FALSE_ALARM_AFTER_THE_LAST_OPUS_PACKET = /^\[opus @ \S+\] Error parsing Opus packet header\.\n$/;

export const fingerprintFrom = (bytes: Buffer): Fingerprint => new Uint32Array(new Uint8Array(bytes).buffer);

const spaced = (flags: string) => flags.split(' ');

function coversWindow(print: Fingerprint, { lengthSeconds }: Window): boolean {
  const heardSeconds = SECONDS_BEFORE_FIRST_POINT + print.length * POINT_SECONDS;
  return heardSeconds >= lengthSeconds - TOLERATED_LOSS_SECONDS;
}

const reportsAnError = (stderr: string): boolean => stderr !== '' && !ONLY_FFMPEG_8_FALSE_ALARM_AFTER_THE_LAST_OPUS_PACKET.test(stderr);

export async function fingerprint(path: string, audioStream: number, window: Window, signal: AbortSignal): Promise<Fingerprint> {
  const unreadable = () => new JobFailure('fakeOrWrongContent', `ffmpeg can't fingerprint ${path}.`);
  const args = [
    ...spaced(`-v error -nostdin -ss ${window.startSeconds} -i`),
    path,
    ...spaced(`-t ${window.lengthSeconds} -map 0:${audioStream} -ac 2 -f chromaprint -fp_format raw pipe:1`),
  ];
  const { exitCode, stdout, stderr } = await childOutput('ffmpeg', args, { signal, timeoutMs: DEFAULT_LIMITS.fingerprintTimeoutMs, nice: true });
  if (exitCode !== 0) throw unreadable();
  const print = fingerprintFrom(stdout);
  const cutShortByAnError = reportsAnError(stderr) && !coversWindow(print, window);
  if (cutShortByAnError) throw unreadable();
  return print;
}
