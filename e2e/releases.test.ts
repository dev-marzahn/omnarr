import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vite-plus/test';

import { archive } from './releases.ts';

const dirs: string[] = [];
const track = (dir: string) => {
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function initRepo(): string {
  const repo = track(mkdtempSync(join(tmpdir(), 'omnarr-releases-test-')));
  execFileSync('git', ['init'], { cwd: repo, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' });
  writeFileSync(join(repo, 'hello.txt'), 'world\n');
  execFileSync('git', ['add', 'hello.txt'], { cwd: repo, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' });
  return repo;
}

describe('archive', () => {
  test('fails with a message naming the commit when the commit is missing from the checkout', () => {
    const repo = initRepo();
    expect(() => archive('deadbeef0000', repo)).toThrow(/commit "deadbeef0000" is not in this checkout/);
  });

  test('extracts a commit present in the checkout', () => {
    const repo = initRepo();
    const out = track(archive('HEAD', repo));
    expect(readFileSync(join(out, 'hello.txt'), 'utf8')).toBe('world\n');
  });
});
