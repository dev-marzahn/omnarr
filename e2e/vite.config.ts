import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: { include: ['fakes/**/*.test.ts', '*.test.ts'] },
});
