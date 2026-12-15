import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vite-plus/test';

import { type CommandInvocation, main, planMutationRuns, runMutationPlans } from './mutate.ts';

const tempDirs: string[] = [];

function createFixtureRepo(): { parent: string; root: string } {
  const parent = mkdtempSync(join(tmpdir(), 'omnarr-mutate-test-'));
  tempDirs.push(parent);
  const root = join(parent, 'repo');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(parent, 'outside.ts'), 'export const outside = 1;\n');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'vp run -r test' } }));

  for (const [workspace, scripts] of [
    ['packages/parser', { test: 'vp test' }],
    ['apps/worker', { test: 'vp test' }],
    ['apps/web', { test: 'vp test', 'prepare:types': 'nuxt prepare' }],
    ['scripts', { test: 'vp test' }],
    ['e2e', { test: 'vp test' }],
    ['e2e/apps/demo', { test: 'vp test' }],
  ] as const) {
    mkdirSync(join(root, workspace), { recursive: true });
    writeFileSync(join(root, workspace, 'package.json'), JSON.stringify({ scripts }));
  }

  for (const file of [
    'packages/parser/src/normalize.ts',
    'packages/parser/src/title.ts',
    'packages/parser/src/types.d.ts',
    'packages/parser/src/dts-helper.ts',
    'packages/parser/src/foots',
    'packages/parser/src/normalize.ts.bak',
    'apps/worker/src/failures.ts',
    'apps/web/lib/unitStates.ts',
    'apps/android/app/src/Main.kt',
    'scripts/pin-images.ts',
    'e2e/run.ts',
    'e2e/apps/demo/index.ts',
    'vite.config.ts',
  ]) {
    const full = join(root, file);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, 'export const x = 1;\n');
  }

  mkdirSync(join(root, 'packages/parser/src/dir.ts'), { recursive: true });

  return { parent, root };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('planMutationRuns', () => {
  test('returns no runs when MUTATION_FILES is unset or empty', () => {
    const { root } = createFixtureRepo();
    expect(planMutationRuns(undefined, root)).toEqual([]);
    expect(planMutationRuns('', root)).toEqual([]);
    expect(planMutationRuns(' ,  ', root)).toEqual([]);
  });

  test('skips android, missing, declaration, non-source, e2e, directory, outside, absolute and root files', () => {
    const { root } = createFixtureRepo();
    const raw = [
      'apps/android/app/src/Main.kt',
      'packages/parser/src/missing.ts',
      'packages/parser/src/types.d.ts',
      'packages/parser/src/foots',
      'packages/parser/src/normalize.ts.bak',
      'packages/parser/src',
      'packages/parser/src/dir.ts',
      'e2e/run.ts',
      'e2e/apps/demo/index.ts',
      'vite.config.ts',
      '../outside.ts',
      join(root, 'packages/parser/src/normalize.ts'),
    ].join(',');
    expect(planMutationRuns(raw, root)).toEqual([]);
  });

  test('skips files whose nearest package.json has no string test script', () => {
    const { root } = createFixtureRepo();
    for (const [workspace, content] of [
      ['packages/null-pkg', 'null'],
      ['packages/no-scripts', JSON.stringify({ name: 'no-scripts' })],
      ['packages/null-scripts', JSON.stringify({ scripts: null })],
      ['packages/non-string-test', JSON.stringify({ scripts: { test: 123 } })],
    ] as const) {
      mkdirSync(join(root, workspace, 'src'), { recursive: true });
      writeFileSync(join(root, workspace, 'package.json'), content);
      writeFileSync(join(root, workspace, 'src/index.ts'), 'export const x = 1;\n');
    }
    const raw = [
      'packages/null-pkg/src/index.ts',
      'packages/no-scripts/src/index.ts',
      'packages/null-scripts/src/index.ts',
      'packages/non-string-test/src/index.ts',
    ].join(',');
    expect(planMutationRuns(raw, root)).toEqual([]);
  });

  test('groups changed files by owning workspace with sorted, deduplicated workspace-relative paths', () => {
    const { root } = createFixtureRepo();
    const raw =
      'packages/parser/src/title.ts, apps/worker/src/failures.ts, packages/parser/src/normalize.ts, packages/parser/src/normalize.ts, packages/parser/src/dts-helper.ts, scripts/pin-images.ts';
    expect(planMutationRuns(raw, root)).toEqual([
      { workspace: 'apps/worker', files: ['src/failures.ts'] },
      { workspace: 'packages/parser', files: ['src/dts-helper.ts', 'src/normalize.ts', 'src/title.ts'] },
      { workspace: 'scripts', files: ['pin-images.ts'] },
    ]);
  });
});

describe('runMutationPlans', () => {
  test('invokes no command when plans are empty', () => {
    const { root } = createFixtureRepo();
    const calls: CommandInvocation[] = [];
    const code = runMutationPlans([], root, (invocation) => {
      calls.push(invocation);
      return 0;
    });
    expect(code).toBe(0);
    expect(calls).toEqual([]);
  });

  test('runs stryker once per workspace in its directory with comma-separated mutated files', () => {
    const { root } = createFixtureRepo();
    const calls: CommandInvocation[] = [];
    const plans = planMutationRuns('packages/parser/src/normalize.ts,packages/parser/src/title.ts,apps/worker/src/failures.ts', root);
    const code = runMutationPlans(plans, root, (invocation) => {
      calls.push(invocation);
      return 0;
    });
    expect(code).toBe(0);
    expect(calls).toEqual([
      {
        command: join(root, 'node_modules', '.bin', 'stryker'),
        args: ['run', join(root, 'stryker.config.json'), '--mutate', 'src/failures.ts'],
        cwd: join(root, 'apps/worker'),
      },
      {
        command: join(root, 'node_modules', '.bin', 'stryker'),
        args: ['run', join(root, 'stryker.config.json'), '--mutate', 'src/normalize.ts,src/title.ts'],
        cwd: join(root, 'packages/parser'),
      },
    ]);
  });

  test('runs prepare:types before stryker when the workspace defines it', () => {
    const { root } = createFixtureRepo();
    const plans = planMutationRuns('apps/web/lib/unitStates.ts', root);
    const calls: CommandInvocation[] = [];
    const code = runMutationPlans(plans, root, (invocation) => {
      calls.push(invocation);
      return 0;
    });
    expect(code).toBe(0);
    expect(calls).toEqual([
      { command: 'bun', args: ['run', 'prepare:types'], cwd: join(root, 'apps/web') },
      {
        command: join(root, 'node_modules', '.bin', 'stryker'),
        args: ['run', join(root, 'stryker.config.json'), '--mutate', 'lib/unitStates.ts'],
        cwd: join(root, 'apps/web'),
      },
    ]);
  });

  test('stops without running stryker when prepare:types fails', () => {
    const { root } = createFixtureRepo();
    const plans = planMutationRuns('apps/web/lib/unitStates.ts', root);
    const calls: CommandInvocation[] = [];
    const code = runMutationPlans(plans, root, (invocation) => {
      calls.push(invocation);
      return 3;
    });
    expect(code).toBe(3);
    expect(calls).toEqual([{ command: 'bun', args: ['run', 'prepare:types'], cwd: join(root, 'apps/web') }]);
  });

  test('stops on the first non-zero stryker exit code', () => {
    const { root } = createFixtureRepo();
    const plans = planMutationRuns('packages/parser/src/normalize.ts,apps/worker/src/failures.ts', root);
    const calls: CommandInvocation[] = [];
    const code = runMutationPlans(plans, root, (invocation) => {
      calls.push(invocation);
      return 2;
    });
    expect(code).toBe(2);
    expect(calls).toHaveLength(1);
  });
});

describe('main', () => {
  test('exits 0 without running stryker when MUTATION_FILES is unset, empty, or only android/missing files', () => {
    const { root } = createFixtureRepo();
    const calls: CommandInvocation[] = [];
    const runner = (invocation: CommandInvocation) => {
      calls.push(invocation);
      return 0;
    };

    expect(main({}, root, runner)).toBe(0);
    expect(main({ MUTATION_FILES: '' }, root, runner)).toBe(0);
    expect(main({ MUTATION_FILES: 'apps/android/app/src/Main.kt,packages/parser/src/missing.ts' }, root, runner)).toBe(0);
    expect(calls).toEqual([]);
  });

  test('runs stryker and returns its exit code for valid MUTATION_FILES', () => {
    const { root } = createFixtureRepo();
    const calls: CommandInvocation[] = [];
    const code = main({ MUTATION_FILES: 'packages/parser/src/normalize.ts' }, root, (invocation) => {
      calls.push(invocation);
      return 4;
    });
    expect(code).toBe(4);
    expect(calls).toEqual([
      {
        command: join(root, 'node_modules', '.bin', 'stryker'),
        args: ['run', join(root, 'stryker.config.json'), '--mutate', 'src/normalize.ts'],
        cwd: join(root, 'packages/parser'),
      },
    ]);
  });
});
