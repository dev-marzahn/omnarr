import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    coverage: {
      include: ['*.ts'],
      exclude: ['*.test.ts', 'vite.config.ts'],
    },
  },
});
