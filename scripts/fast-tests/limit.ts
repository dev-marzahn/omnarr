import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { run } from '../run.ts';

export type SlowTest = { id: string; name: string; file: string; packageFolder: string; tookMs: number };

type RunTests = (vitestArgs: string[], env: NodeJS.ProcessEnv) => void;

export function testsSlowTwice(runTests: RunTests, limitMs: number): SlowTest[] {
  const slowOnce = slowTestsOf(runTests, limitMs);
  const byPackage = Map.groupBy(slowOnce, ({ packageFolder }) => packageFolder);
  const slowInAFreshProcess = [...byPackage].flatMap(([packageFolder, slowTests]) => {
    const files = new Set(slowTests.map(({ file }) => file));
    return slowTestsOf((vitestArgs, env) => run('vp', ['test', ...vitestArgs, ...files], { cwd: packageFolder, env }), limitMs);
  });
  const slowOnceIds = new Set(slowOnce.map(({ id }) => id));
  return slowInAFreshProcess.filter(({ id }) => slowOnceIds.has(id));
}

function slowTestsOf(runTests: RunTests, limitMs: number): SlowTest[] {
  const folder = mkdtempSync(join(tmpdir(), 'slow-tests-'));
  const log = join(folder, 'log.jsonl');
  try {
    writeFileSync(log, '');
    runTests(['--config', join(import.meta.dirname, 'vite.config.ts')], { SLOW_TESTS_LOG: log, SLOW_TEST_LIMIT_MS: String(limitMs) });
    return readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line): SlowTest => JSON.parse(line));
  } finally {
    rmSync(folder, { recursive: true });
  }
}
