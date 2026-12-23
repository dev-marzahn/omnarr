import { configDefaults, defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      '**/cliff.toml',
      '**/compose*.yml',
      '**/.github/{workflows,actions}/**',
      '**/{scripts,e2e}/*.ts',
      '**/scripts/fast-tests/**',
      '**/packages/parser/test/golden/*.jsonl',
    ],
    coverage: {
      include: ['*.ts'],
      exclude: ['*.test.ts', 'vite.config.ts'],
    },
  },
});
