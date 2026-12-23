import { configDefaults, defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, '**/apps/web/**/*.{ts,vue}'],
    coverage: {
      include: ['composables/**/*.ts', 'lib/**/*.ts', 'middleware/**/*.ts', 'plugins/**/*.ts'],
    },
  },
});
