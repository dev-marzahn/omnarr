import { execFile } from 'node:child_process';

export type WebVttConverter = (path: string, track: number | undefined) => Promise<Buffer | undefined>;

export type SubtitleFile = { path: string; size: number; mtimeMs: number };
export type Subtitles = (file: SubtitleFile, track: number | undefined) => Promise<Buffer | undefined>;

const CONVERSION_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_SUBTITLE_BYTES = 16 * 1024 * 1024;

export const ffmpegWebVtt: WebVttConverter = (path, track) =>
  new Promise((resolve) => {
    const stream = track === undefined ? '0:s:0' : `0:${track}`;
    execFile(
      'ffmpeg',
      ['-nostdin', '-v', 'error', '-i', `file:${path}`, '-map', stream, '-f', 'webvtt', 'pipe:1'],
      { encoding: 'buffer', timeout: CONVERSION_TIMEOUT_MS, maxBuffer: MAX_SUBTITLE_BYTES },
      (error, stdout) => resolve(error ? undefined : stdout),
    );
  });

function runLimit(maxRuns: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active < maxRuns) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

export function cachedSubtitles(convert: WebVttConverter, { maxRuns, maxBytes }: { maxRuns: number; maxBytes: number }): Subtitles {
  const converted = new Map<string, Buffer>();
  const running = new Map<string, Promise<Buffer | undefined>>();
  const limit = runLimit(maxRuns);
  let cachedBytes = 0;

  const keep = (key: string, vtt: Buffer) => {
    converted.set(key, vtt);
    cachedBytes += vtt.length;
    for (const [oldest, old] of converted) {
      if (cachedBytes <= maxBytes) break;
      converted.delete(oldest);
      cachedBytes -= old.length;
    }
  };

  return (file, track) => {
    const key = JSON.stringify([file.path, file.size, file.mtimeMs, track ?? null]);
    const cached = converted.get(key);
    if (cached) {
      converted.delete(key);
      converted.set(key, cached);
      return Promise.resolve(cached);
    }
    const pending = running.get(key);
    if (pending) return pending;
    const run = limit(() => convert(file.path, track))
      .then((vtt) => {
        if (vtt && vtt.length <= maxBytes) keep(key, vtt);
        return vtt;
      })
      .finally(() => running.delete(key));
    running.set(key, run);
    return run;
  };
}
