import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const pathsUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? pathsUnder(path) : entry.name.endsWith('.vue') ? [path] : [];
  });

export const vueFiles = (): { name: string; source: string }[] =>
  pathsUnder(root).map((path) => ({ name: path.slice(root.length), source: readFileSync(path, 'utf8') }));
