import { appendFileSync } from 'node:fs';

import { afterEach, beforeEach } from 'vite-plus/test';

import type { SlowTest } from './limit.ts';

const { SLOW_TESTS_LOG: log, SLOW_TEST_LIMIT_MS: limitMs } = process.env;
if (!log || !limitMs) throw new Error('The limit on slow tests is set by `bun run check-changed`: run that, or `vp test` without this config.');

const packageFolder = process.cwd();
const realNow = performance.now.bind(performance);

let startedAt = 0;

beforeEach(() => {
  startedAt = realNow();
});

afterEach(({ task }) => {
  const tookMs = Math.round(realNow() - startedAt);
  if (tookMs <= Number(limitMs)) return;
  const slowTest: SlowTest = { id: task.id, name: task.fullTestName, file: task.file.filepath, packageFolder, tookMs };
  appendFileSync(log, `${JSON.stringify(slowTest)}\n`);
});
