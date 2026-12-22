// The media fixtures' folder, and whether the real tools the media tests run
// (ffmpeg, ffprobe, unar, lsar) are installed. A missing tool skips its tests
// with a notice, unless OMNARR_REQUIRE_MEDIA_TOOLS=1 (CI's worker-image job),
// where it fails them.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MEDIA = fileURLToPath(new URL('.', import.meta.url));

export const REAL_FFMPEG_ON_SHARED_CPU = { timeout: 20_000 };

/** True when every named tool runs; false (with a notice) or a throw when one is missing. */
export function mediaTools(...names: string[]): boolean {
  return allPresent(names.filter((name) => (spawnSync(name, ['-h'], { stdio: 'ignore' }).error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'));
}

export function ffmpegMuxer(name: string): boolean {
  const { stdout } = spawnSync('ffmpeg', ['-hide_banner', '-h', `muxer=${name}`], { encoding: 'utf8' });
  return allPresent(stdout?.startsWith(`Muxer ${name} `) ? [] : [`ffmpeg's ${name} muxer`]);
}

function allPresent(missing: string[]): boolean {
  if (missing.length === 0) return true;
  if (process.env.OMNARR_REQUIRE_MEDIA_TOOLS === '1')
    throw new Error(`OMNARR_REQUIRE_MEDIA_TOOLS=1, but ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not installed.`);
  // Straight to stderr: the test runner doesn't show console output from collection.
  process.stderr.write(`NOTICE: skipping the tests that need ${missing.join(', ')}: not installed. Set OMNARR_REQUIRE_MEDIA_TOOLS=1 to require them.\n`);
  return false;
}
