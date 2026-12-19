import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = 'apps/android';
const baseRef = 'origin/main';

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

function changedAndroidFiles(): string[] {
  const mergeBase = git('merge-base', baseRef, 'HEAD');
  const changed = git('diff', '--name-only', mergeBase, '--', androidDir);
  const untracked = git('ls-files', '--others', '--exclude-standard', '--', androidDir);
  return [changed, untracked].flatMap((list) => list.split('\n')).filter(Boolean);
}

const changed = changedAndroidFiles();
if (changed.length === 0) {
  console.log(`No change under ${androidDir}/ since ${baseRef}: skipping the Android check.`);
  process.exit(0);
}

console.log(`${changed.length} file(s) under ${androidDir}/ changed since ${baseRef}: running detekt and the unit tests.`);
const gradle = spawnSync('./gradlew', ['fastCheck'], { cwd: join(repoRoot, androidDir), stdio: 'inherit' });
if (gradle.error) throw gradle.error;
process.exit(gradle.status ?? 1);
