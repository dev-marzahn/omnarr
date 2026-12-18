import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    coverage: {
      include: ['src/**/*.ts'],
    },
  },
});
