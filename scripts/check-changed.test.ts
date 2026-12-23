import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vite-plus/test';

import { changedFiles, reachOf } from './check-changed.ts';

describe('in a repository whose base has moved on', () => {
  let repo: string;

  const config = ['user.name=Test', 'user.email=test@example.com', 'core.hooksPath=/dev/null'].flatMap((setting) => ['-c', setting]);
  const git = (...args: string[]) => execFileSync('git', [...config, ...args], { cwd: repo, stdio: 'pipe' });
  const write = (name: string, text: string) => writeFileSync(join(repo, name), text);
  const commit = (...names: string[]) => {
    for (const name of names) write(name, `${name} as committed`);
    git('add', '--', ...names);
    git('commit', '-m', names.join());
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'check-changed-'));
    git('init');
    commit('edited', 'moved', 'untouched');
    git('checkout', '-b', 'base');
    commit('gained by the base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-b', 'branch', 'HEAD~1');
    commit('committed');
  });

  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test('a change is everything committed, uncommitted or untracked since the merge base, and both paths of a move', () => {
    write('edited', 'uncommitted');
    renameSync(join(repo, 'moved'), join(repo, 'moved to'));
    git('add', 'moved', 'moved to');
    write('untracked ü', '');
    expect(changedFiles(repo).sort()).toEqual(['committed', 'edited', 'moved', 'moved to', 'untracked ü']);
  });
});

const NOTHING = { everyTest: false, nuxtBuild: false, android: false };
const NUXT_BUILD = { ...NOTHING, nuxtBuild: true };
const ANDROID = { ...NOTHING, android: true };
const EVERY_TEST = { ...NUXT_BUILD, everyTest: true };

test.each([
  ['README.md', NOTHING],
  ['packages/backend/convex/crons.ts', NOTHING],
  ['packages/contracts/test/jobs.test.ts', NOTHING],
  ['apps/web/pages/watch/[workId]/index.vue', NUXT_BUILD],
  ['packages/contracts/src/jobs.ts', NUXT_BUILD],
  ['packages/backend/convex/_generated/api.d.ts', NUXT_BUILD],
  ['apps/worker/package.json', EVERY_TEST],
  ['package.json', EVERY_TEST],
  ['bun.lock', EVERY_TEST],
  ['vite.config.ts', EVERY_TEST],
  ['tsconfig.json', EVERY_TEST],
  ['apps/android/.editorconfig', ANDROID],
])('the parts a change to %s reaches', (file, reach) => {
  expect(reachOf(['LICENSE', file])).toEqual(reach);
});
