import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BACKEND_IMAGE, PROJECT, WEB_IMAGE, WORKER_IMAGE } from './image.ts';
import type { ProjectImages } from './stack.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export type Release = { version: string; dir: string; images: ProjectImages };

const DOCKERFILES = { backend: 'packages/backend/Dockerfile', worker: 'apps/worker/Dockerfile', web: 'apps/web/Dockerfile' } as const;

/** A commit's files in a new temporary folder, as `git archive` gives them. */
export function archive(rev: string, cwd: string): string {
  try {
    execFileSync('git', ['cat-file', '-e', `${rev}^{commit}`], { cwd, stdio: 'pipe' });
  } catch {
    throw new Error(`commit "${rev}" is not in this checkout`);
  }
  const dir = mkdtempSync(join(tmpdir(), `omnarr-release-${rev}-`));
  try {
    const tar = execFileSync('git', ['archive', rev], { cwd, maxBuffer: 256 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', dir], { input: tar, stdio: ['pipe', 'inherit', 'inherit'] });
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function build(context: string, name: keyof typeof DOCKERFILES, version: string, tag: string, options: string[] = []): string {
  const args = ['build', '-q', '-f', join(context, DOCKERFILES[name]), '--build-arg', `OMNARR_VERSION=${version}`, ...options, '-t', tag, context];
  execFileSync('docker', args, { stdio: 'inherit' });
  return tag;
}

const buildAll = (context: string, version: string, suffix: string): ProjectImages => ({
  backend: build(context, 'backend', version, `omnarr-backend:${PROJECT}-${suffix}`),
  worker: build(context, 'worker', version, `omnarr-worker:${PROJECT}-${suffix}`),
  web: build(context, 'web', version, `omnarr-web:${PROJECT}-${suffix}`),
});

async function releaseFile(version: string, name: string): Promise<string> {
  const response = await fetch(`https://github.com/dev-marzahn/omnarr/releases/download/v${version}/${name}`);
  if (!response.ok) throw new Error(`release v${version} has no ${name} (HTTP ${response.status})`);
  return response.text();
}

function imagesFrom(source: string, find: (name: string) => string | undefined): ProjectImages {
  const image = (name: string): string => {
    const found = find(name);
    if (!found) throw new Error(`no ${name} image in ${source}`);
    return found;
  };
  return { backend: image('omnarr-backend'), worker: image('omnarr-worker'), web: image('omnarr-web') };
}

export async function publishedRelease(version: string): Promise<Release> {
  const dir = mkdtempSync(join(tmpdir(), `omnarr-release-${version}-`));
  for (const file of ['compose.yml', 'compose.vpn.yml']) writeFileSync(join(dir, file), await releaseFile(version, file));
  const compose = readFileSync(join(dir, 'compose.yml'), 'utf8');
  const images = imagesFrom(`release v${version}'s compose.yml`, (name) =>
    new RegExp(`image:\\s*(\\S*/${name}:\\S+)`).exec(compose)?.[1]?.replace(/\$\{OMNARR_TAG:-[^}]*\}/, version),
  );
  return { version, dir, images };
}

export function lastStableVersion(cwd: string): string {
  const tags = execFileSync('git', ['tag', '--merged', 'HEAD', '--sort=-version:refname'], { cwd, encoding: 'utf8' }).split('\n');
  const stable = tags.find((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  if (!stable) throw new Error("this checkout's history has no tag of a stable release");
  return stable.slice(1);
}

type PublishedImage = { image: string; digest: string };

const isPublishedImage = (entry: Record<keyof PublishedImage, unknown>): entry is PublishedImage =>
  typeof entry.image === 'string' && typeof entry.digest === 'string';

export function publishedImages(list: string): ProjectImages {
  const entries: Record<keyof PublishedImage, unknown>[] = JSON.parse(list);
  const published = entries.filter(isPublishedImage);
  return imagesFrom(`the published images ${list}`, (name) => {
    const found = published.find(({ image }) => image.endsWith(`/${name}`));
    return found && `${found.image}@${found.digest}`;
  });
}

/** The release to upgrade from. */
export async function fromRelease(defaultCommit: string): Promise<Release> {
  const published = process.env.E2E_FROM_VERSION;
  if (published) return publishedRelease(published === 'stable' ? lastStableVersion(root) : published);
  const version = process.env.E2E_FROM_LOCAL_VERSION || '0.1.0-p1';
  const dir = archive(process.env.E2E_FROM_COMMIT || defaultCommit, root);
  return { version, dir, images: buildAll(dir, version, version) };
}

/** This checkout, as the release under test. */
export function toRelease(): Release {
  const version = process.env.E2E_TO_VERSION || '0.2.0-p2';
  const published = process.env.E2E_TO_IMAGES;
  return { version, dir: root, images: published === undefined ? buildAll(root, version, 'to') : publishedImages(published) };
}

export function rebuiltWebRelease(): Release {
  const version = '0.0.0-dev+rebuilt';
  const web = build(root, 'web', version, `omnarr-web:${PROJECT}-rebuilt`, ['--no-cache-filter', 'build']);
  return { version, dir: root, images: { backend: BACKEND_IMAGE, worker: WORKER_IMAGE, web } };
}

export function promotedWebRelease(): Release {
  const version = '100.1.0';
  const web = `omnarr-web:${PROJECT}-promoted`;
  const dockerfile = `FROM ${WEB_IMAGE}\nENV APP_VERSION=${version} APP_CHANNEL=release\n`;
  execFileSync('docker', ['build', '-q', '-t', web, '-'], { input: dockerfile, stdio: ['pipe', 'inherit', 'inherit'] });
  return { version, dir: root, images: { backend: BACKEND_IMAGE, worker: WORKER_IMAGE, web } };
}

/**
 * The upgrade's crash loop: "to"'s backend, built from HEAD with one more
 * migration, which throws on the first row. Only the e2e builds it.
 */
export function failingBackend(to: Release): string {
  const dir = archive('HEAD', root);
  const migrations = join(dir, 'packages/backend/convex/migrations');
  writeFileSync(
    join(migrations, '9999_fails_on_purpose.ts'),
    [
      "import { defineMigration } from './_generated';",
      '',
      "// stackUpgrade's fixture: a migration that fails on purpose.",
      "export default defineMigration({ table: 'works', migrateOne: () => { throw new Error('fails on purpose'); } });",
      '',
    ].join('\n'),
  );
  const generated = join(migrations, '_generated.ts');
  const list = readFileSync(generated, 'utf8');
  const last = /( *)internal\.migrations\["[^"]+"\]\.default,\n(?!\s*internal)/.exec(list)!;
  writeFileSync(generated, list.replace(last[0], `${last[0]}${last[1]}internal.migrations["9999_fails_on_purpose"].default,\n`));
  return build(dir, 'backend', to.version, `omnarr-backend:${PROJECT}-failing`);
}
