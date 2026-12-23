import { configDefaults, defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    include: ['fakes/**/*.test.ts', '*.test.ts'],
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, '**/e2e/*.e2e.ts', '**/e2e/fakes/usenet/media/*.mkv'],
    coverage: {
      include: ['fakes/**/*.ts', '*.ts'],
      exclude: ['**/*.test.ts', '*.e2e.ts', 'vite*.config.ts'],
    },
  },
});
