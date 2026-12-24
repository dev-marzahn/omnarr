import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import { archive, lastStableVersion, publishedImages, publishedRelease, toRelease } from './releases.ts';

const dirs: string[] = [];
const track = (dir: string) => {
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

test('an upgrade starts from the highest stable release in the history, never a prerelease or a channel', () => {
  const repo = initRepo();
  for (const tag of ['v100.9.0', 'v100.10.0', 'v101.0.0-p1', 'canary', 'nightly']) execFileSync('git', ['tag', tag], { cwd: repo, stdio: 'pipe' });
  expect(lastStableVersion(repo)).toBe('100.10.0');
});

describe('publishedRelease', () => {
  const serveCompose = (tagOf: (name: string) => string) => {
    const services = ['worker', 'backend', 'web'].map((name) => `  ${name}:\n    image: ghcr.io/dev-marzahn/omnarr-${name}:${tagOf(name)}\n`);
    vi.stubGlobal('fetch', async () => new Response(`services:\n${services.join('')}`));
  };

  test('runs the images a release pins by digest', async () => {
    serveCompose((name) => `100.0.2@sha256:${name}`);
    const { dir, images } = await publishedRelease('100.0.2');
    track(dir);
    expect(images).toEqual({
      backend: 'ghcr.io/dev-marzahn/omnarr-backend:100.0.2@sha256:backend',
      worker: 'ghcr.io/dev-marzahn/omnarr-worker:100.0.2@sha256:worker',
      web: 'ghcr.io/dev-marzahn/omnarr-web:100.0.2@sha256:web',
    });
  });

  test('runs exactly that release when its files name the version line, which later releases move', async () => {
    serveCompose(() => '${OMNARR_TAG:-100}');
    const { dir, images } = await publishedRelease('100.1.0');
    track(dir);
    expect(images).toEqual({
      backend: 'ghcr.io/dev-marzahn/omnarr-backend:100.1.0',
      worker: 'ghcr.io/dev-marzahn/omnarr-worker:100.1.0',
      web: 'ghcr.io/dev-marzahn/omnarr-web:100.1.0',
    });
  });
});

describe('publishedImages', () => {
  const published = ['backend', 'worker', 'web'].map((name) => ({
    image: `ghcr.io/dev-marzahn/omnarr-${name}`,
    'tag-suffix': '',
    digest: `sha256:${name}`,
  }));

  test('takes each image by its digest', () => {
    expect(publishedImages(JSON.stringify(published))).toEqual({
      backend: 'ghcr.io/dev-marzahn/omnarr-backend@sha256:backend',
      worker: 'ghcr.io/dev-marzahn/omnarr-worker@sha256:worker',
      web: 'ghcr.io/dev-marzahn/omnarr-web@sha256:web',
    });
  });

  test('refuses a list without one of the three images', () => {
    expect(() => publishedImages(JSON.stringify(published.slice(1)))).toThrow(/no omnarr-backend/);
  });

  test('refuses an image without a digest', () => {
    const [backend, worker, web] = published;
    expect(() => publishedImages(JSON.stringify([backend, worker, { image: web!.image }]))).toThrow(/no omnarr-web/);
  });
});

test('an empty list of published images is refused, never replaced by a local build', () => {
  vi.stubEnv('E2E_TO_IMAGES', '');
  vi.stubEnv('PATH', '');
  expect(() => toRelease()).toThrow(SyntaxError);
});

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
