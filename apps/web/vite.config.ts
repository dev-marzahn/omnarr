import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    coverage: {
      include: ['composables/**/*.ts', 'lib/**/*.ts', 'middleware/**/*.ts', 'plugins/**/*.ts'],
    },
  },
});
