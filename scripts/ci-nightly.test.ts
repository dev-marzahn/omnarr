import { describe, expect, it } from 'vite-plus/test';

import { buildE2eMatrix, selectPreviousRelease, shouldRunNightly, verifyGreenNightly, type WorkflowJob, type WorkflowRun } from './ci-nightly.ts';

describe('selectPreviousRelease', () => {
  it('skips canary and nightly tags to return the newest real release', () => {
    expect(selectPreviousRelease(['canary', 'nightly', 'v100.0.2', 'v100.0.1'])).toBe('v100.0.2');
  });

  it('excludes the release being created', () => {
    expect(selectPreviousRelease(['canary', 'v100.1.0', 'nightly', 'v100.0.2'], 'v100.1.0')).toBe('v100.0.2');
  });

  it('starts upgrades from stable even after a numbered prerelease', () => {
    expect(selectPreviousRelease(['canary', 'nightly', 'v100.1.0-p1', 'v100.0.2'])).toBe('v100.0.2');
  });

  it('returns undefined when only channel tags exist', () => {
    expect(selectPreviousRelease(['canary', 'nightly'])).toBeUndefined();
  });
});

describe('shouldRunNightly', () => {
  const run = (overrides: Partial<WorkflowRun> & Pick<WorkflowRun, 'id' | 'head_sha'>): WorkflowRun => ({
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  });

  it('skips when main is still at the commit the last nightly ran on', () => {
    expect(shouldRunNightly('aaa111', [run({ id: 10, head_sha: 'aaa111' })]).run).toBe(false);
  });

  it('runs when main has moved past the last nightly commit', () => {
    expect(shouldRunNightly('bbb222', [run({ id: 10, head_sha: 'aaa111' })]).run).toBe(true);
  });

  it('runs when no prior completed nightly exists', () => {
    expect(shouldRunNightly('aaa111', []).run).toBe(true);
  });

  it('ignores the current run id and cancelled runs', () => {
    const runs = [
      run({ id: 20, head_sha: 'bbb222', status: 'in_progress', conclusion: null }),
      run({ id: 19, head_sha: 'bbb222', conclusion: 'cancelled' }),
      run({ id: 18, head_sha: 'aaa111', conclusion: 'failure' }),
    ];
    expect(shouldRunNightly('bbb222', runs, { currentRunId: 20 }).run).toBe(true);
    expect(shouldRunNightly('aaa111', runs, { currentRunId: 20 }).run).toBe(false);
  });
});

describe('verifyGreenNightly', () => {
  const run = (id: number, head_sha: string, conclusion: string | null): WorkflowRun => ({
    id,
    head_sha,
    status: 'completed',
    conclusion,
  });

  it.each(['Publish nightly', 'Publish nightly / Publish the nightly prerelease'])('accepts a green run with a successful %s job', (name) => {
    const jobs = new Map<number, WorkflowJob[]>([
      [
        42,
        [
          { name: 'End-to-end (install)', conclusion: 'success' },
          { name, conclusion: 'success' },
        ],
      ],
    ]);
    expect(verifyGreenNightly('abc123', [run(42, 'abc123', 'success')], jobs)).toEqual({ ok: true, runId: 42 });
  });

  it('refuses a commit whose nightly run failed', () => {
    const result = verifyGreenNightly('abc123', [run(42, 'abc123', 'failure')], new Map());
    expect(result.ok).toBe(false);
  });

  it('refuses a commit whose only green run skipped publishing', () => {
    const jobs = new Map<number, WorkflowJob[]>([[43, [{ name: 'Publish nightly / Publish the nightly prerelease', conclusion: 'skipped' }]]]);
    const result = verifyGreenNightly('abc123', [run(43, 'abc123', 'success'), run(42, 'abc123', 'failure')], jobs);
    expect(result.ok).toBe(false);
  });

  it('refuses a commit with no completed nightly run', () => {
    const result = verifyGreenNightly('abc123', [run(41, 'other000', 'success')], new Map());
    expect(result.ok).toBe(false);
  });
});

describe('buildE2eMatrix', () => {
  it('parses scenarios from e2e --list and excludes stackUpgrade', () => {
    const raw = JSON.stringify([
      { scenario: 'install', kind: 'e2e', feature: 'install' },
      { scenario: 'stackUpgrade', kind: 'e2e', feature: 'upgrade' },
      { scenario: 'tv', kind: 'ui', feature: 'tv' },
    ]);
    expect(buildE2eMatrix(raw)).toEqual([
      { scenario: 'install', kind: 'e2e' },
      { scenario: 'tv', kind: 'ui' },
    ]);
  });

  it('rejects malformed entries', () => {
    expect(() => buildE2eMatrix(JSON.stringify([{ scenario: 'install', kind: 'bogus', feature: 'install' }]))).toThrow();
  });
});
