import { configDefaults, defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, '**/packages/parser/test/golden/*.jsonl'],
    coverage: {
      include: ['src/**/*.ts'],
    },
  },
});
