import { describe, expect, it } from 'vite-plus/test';

import { verifyGreenNightly, type WorkflowJob, type WorkflowRun } from './ci-nightly.ts';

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
          { name: 'suites / End-to-end (install)', conclusion: 'success' },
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
