import { type ChildProcess, spawn, type SpawnOptions } from 'node:child_process';

import { childOutput } from '../runtime/child.ts';

export type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export type Remux = {
  startSeconds: (path: string, at: number, signal: AbortSignal) => Promise<number | undefined>;
  stream: (path: string, audio: number, at: number) => ChildProcess;
};

export type Slots = { take: () => (() => void) | undefined };

export const MAX_REMUX_STREAMS = 4;
export const MAX_START_PROBES = 4;

export function slots(max: number): Slots {
  let taken = 0;
  return {
    take: () => {
      if (taken >= max) return undefined;
      taken += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        taken -= 1;
      };
    },
  };
}

const START_TIMEOUT_MS = 30_000;
const MAIN_VIDEO = '0:V:0';

const seekInput = (path: string, at: number) => ['-nostdin', '-v', 'error', '-ss', String(at), '-i', `file:${path}`];

export function firstPresentationSeconds(framemd5: string): number | undefined {
  const lines = framemd5.split('\n');
  const timeBase = /^#tb 0: (\d+)\/(\d+)$/m.exec(framemd5);
  const packet = lines.find((line) => line !== '' && !line.startsWith('#'));
  const pts = packet?.split(',')[2]?.trim();
  if (!timeBase || pts === undefined || pts === '') return undefined;
  const seconds = (Number(pts) * Number(timeBase[1])) / Number(timeBase[2]);
  return Number.isFinite(seconds) ? seconds : undefined;
}

export function ffmpegRemux(run: Spawn = spawn): Remux {
  return {
    startSeconds: (path, at, signal) =>
      childOutput('ffmpeg', [...seekInput(path, at), '-map', MAIN_VIDEO, '-c', 'copy', '-copyts', '-frames:v', '1', '-f', 'framemd5', 'pipe:1'], {
        signal,
        timeoutMs: START_TIMEOUT_MS,
      }).then(
        ({ exitCode, stdout }) => (exitCode === 0 ? firstPresentationSeconds(stdout.toString()) : undefined),
        () => undefined,
      ),
    stream: (path, audio, at) =>
      run(
        'ffmpeg',
        [
          ...seekInput(path, at),
          '-map',
          MAIN_VIDEO,
          '-map',
          `0:${audio}`,
          '-c',
          'copy',
          '-f',
          'mp4',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      ),
  };
}
