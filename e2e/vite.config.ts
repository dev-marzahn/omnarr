import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: { include: ['fakes/**/*.test.ts', 'dump.test.ts', 'host.test.ts', 'releases.test.ts'] },
});
