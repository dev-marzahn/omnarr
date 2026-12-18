import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    include: ['fakes/**/*.test.ts', '*.test.ts'],
    coverage: {
      include: ['fakes/**/*.ts', '*.ts'],
      exclude: ['**/*.test.ts', '*.e2e.ts', 'vite*.config.ts'],
    },
  },
});
