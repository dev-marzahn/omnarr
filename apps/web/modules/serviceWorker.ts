import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { defineNuxtModule } from 'nuxt/kit';
import { build } from 'vite-plus';

import { featuresOfBuild } from '../lib/features';
import type { AppBuild } from '../serviceWorker/keptApp';

const WORKER = 'sw.js';
const NAMES_THE_NEWEST_BUILD = '/_nuxt/builds/latest.json';

async function publicFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const paths = entries.filter((entry) => entry.isFile()).map((entry) => `/${relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/')}`);
  return paths.filter((path) => path !== NAMES_THE_NEWEST_BUILD).sort();
}

export default defineNuxtModule((_options, nuxt) => {
  const { offlineDownloads } = featuresOfBuild(nuxt.options.dev);
  const entry = join(nuxt.options.rootDir, 'serviceWorker', offlineDownloads ? 'keep.ts' : 'remove.ts');

  nuxt.hook('nitro:build:public-assets', async (nitro) => {
    const { publicDir } = nitro.options.output;
    const app: AppBuild = { id: nuxt.options.buildId, files: await publicFiles(publicDir) };
    await build({
      configFile: false,
      logLevel: 'warn',
      publicDir: false,
      define: { APP_BUILD: JSON.stringify(app) },
      build: {
        outDir: publicDir,
        emptyOutDir: false,
        rolldownOptions: { input: entry, output: { format: 'iife', entryFileNames: WORKER } },
      },
    });
  });
});
