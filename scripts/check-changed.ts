import { execFileSync } from 'node:child_process';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { testsSlowTwice } from './fast-tests/limit.ts';
import { run } from './run.ts';

const BASE = 'origin/main';
const SLOW_TEST_LIMIT_MS = 2_000;

const SHARED_CONFIG = /^(bun\.lock|tsconfig\.json|vite\.config\.ts|(.+\/)?package\.json)$/;
const NUXT_SOURCES = /^(apps\/web|packages\/contracts\/src|packages\/backend\/convex\/_generated)\//;
const ANDROID = /^apps\/android\//;

export type Reach = { everyTest: boolean; nuxtBuild: boolean; android: boolean };

export function changedFiles(repo: string): string[] {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const mergeBase = git('merge-base', BASE, 'HEAD').trim();
  const tracked = git('diff', '--name-only', '--no-renames', '-z', mergeBase);
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
  return `${tracked}${untracked}`.split('\0').filter(Boolean);
}

export function reachOf(files: string[]): Reach {
  const everyTest = files.some((file) => SHARED_CONFIG.test(file));
  return {
    everyTest,
    nuxtBuild: everyTest || files.some((file) => NUXT_SOURCES.test(file)),
    android: files.some((file) => ANDROID.test(file)),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = join(fileURLToPath(import.meta.url), '../..');
  const { everyTest, nuxtBuild, android } = reachOf(changedFiles(repo));
  const bothPathsOfARename = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.renames', GIT_CONFIG_VALUE_0: 'false' };
  const selection = everyTest ? [] : ['--changed', BASE];
  const testArgs = process.argv.slice(2);

  run('vp', ['run', '--filter', '@omnarr/web', nuxtBuild ? 'build' : 'prepare:types'], { cwd: repo });
  run('vp', ['check'], { cwd: repo });
  const slowTests = testsSlowTwice(
    (vitestArgs, env) => run('vp', ['run', '-r', 'test', ...vitestArgs, ...selection, ...testArgs], { cwd: repo, env: { ...bothPathsOfARename, ...env } }),
    SLOW_TEST_LIMIT_MS,
  );
  if (slowTests.length > 0) {
    const lines = slowTests.map(({ name, file, tookMs }) => `  ${relative(repo, file)}: "${name}" took ${tookMs} ms`);
    throw new Error(`Slow tests, over the limit of ${SLOW_TEST_LIMIT_MS} ms in two runs:\n${lines.join('\n')}`);
  }
  if (android) run('./gradlew', ['fastCheck', ':app:lintRelease'], { cwd: join(repo, 'apps/android') });

  console.log(`Checked the change since ${BASE}: format, lint, types and ${everyTest ? 'every test' : 'the tests it reaches'}.`);
  if (!nuxtBuild) console.log('Skipped the Nuxt build: the change reaches nothing it builds from.');
  if (!android) console.log('Skipped the Android check: nothing under apps/android/ changed.');
}
