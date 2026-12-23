import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { defineNuxtModule } from 'nuxt/kit';
import { build } from 'vite-plus';

import type { AppBuild } from '../serviceWorker/keptApp';

const WORKERS = ['keep', 'remove'];
const NAMES_THE_NEWEST_BUILD = '/_nuxt/builds/latest.json';

async function publicFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const paths = entries.filter((entry) => entry.isFile()).map((entry) => `/${relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/')}`);
  return paths.filter((path) => path !== NAMES_THE_NEWEST_BUILD).sort();
}

export default defineNuxtModule((_options, nuxt) => {
  const outDir = join(nuxt.options.buildDir, 'serviceWorker');

  nuxt.hook('nitro:config', (nitro) => {
    nitro.serverAssets = [...(nitro.serverAssets ?? []), { baseName: 'serviceWorker', dir: outDir }];
  });

  nuxt.hook('nitro:build:public-assets', async (nitro) => {
    const app: AppBuild = { id: nuxt.options.buildId, files: await publicFiles(nitro.options.output.publicDir) };
    const buildWorker = (name: string) =>
      build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        define: { APP_BUILD: JSON.stringify(app) },
        build: {
          outDir,
          emptyOutDir: false,
          rolldownOptions: { input: join(nuxt.options.rootDir, 'serviceWorker', `${name}.ts`), output: { format: 'iife', entryFileNames: `${name}.js` } },
        },
      });
    await Promise.all(WORKERS.map(buildWorker));
  });
});
