import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vite-plus/test';

import { run } from '../run.ts';
import { testsSlowTwice } from './limit.ts';

const folder = mkdtempSync(join(tmpdir(), 'limit-test-'));
let slowTwice: string[];

beforeAll(() => {
  const fixture = join(import.meta.dirname, 'fixture');
  vi.stubEnv('STALLED_MARKER', join(folder, 'stalled'));
  slowTwice = testsSlowTwice((vitestArgs, env) => run('vp', ['test', ...vitestArgs], { cwd: fixture, env }), 500).map(({ name }) => name);
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

test('a test is over the limit when it is slow again in a fresh process, on first use or under a fake clock, but not after one stall', () => {
  expect(slowTwice).toEqual(['slow on first use', 'slow under a fake clock']);
});
