import { join } from 'node:path';

import { defineConfig, mergeConfig, type UserConfig } from 'vite-plus';

const { default: packageConfig }: { default: UserConfig } = await import(join(process.cwd(), 'vite.config.ts'));

export default defineConfig(
  mergeConfig(packageConfig, {
    test: {
      setupFiles: [join(import.meta.dirname, 'slowTests.ts')],
      testTimeout: 20_000,
    },
  }),
);
