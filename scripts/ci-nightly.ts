import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export type WorkflowRun = {
  id: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
};

export type WorkflowJob = {
  name: string;
  conclusion: string | null;
};

export type NightlyVerification = { ok: true; runId: number } | { ok: false; reason: string };

const NIGHTLY_PUBLISH_JOB_NAME = 'Publish nightly / Publish the nightly prerelease';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkflowRuns(raw: unknown): WorkflowRun[] {
  if (!isRecord(raw) || !Array.isArray(raw.workflow_runs)) {
    throw new Error('expected workflow_runs array in GitHub API response');
  }
  const runs: WorkflowRun[] = [];
  for (const item of raw.workflow_runs) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'number' ||
      typeof item.head_sha !== 'string' ||
      typeof item.status !== 'string' ||
      (item.conclusion !== null && typeof item.conclusion !== 'string')
    ) {
      throw new Error(`invalid workflow run entry: ${JSON.stringify(item)}`);
    }
    runs.push({
      id: item.id,
      head_sha: item.head_sha,
      status: item.status,
      conclusion: item.conclusion,
    });
  }
  return runs;
}

function parseWorkflowJobs(raw: unknown): WorkflowJob[] {
  if (!isRecord(raw) || !Array.isArray(raw.jobs)) {
    throw new Error('expected jobs array in GitHub API response');
  }
  const jobs: WorkflowJob[] = [];
  for (const item of raw.jobs) {
    if (!isRecord(item) || typeof item.name !== 'string' || (item.conclusion !== null && typeof item.conclusion !== 'string')) {
      throw new Error(`invalid workflow job entry: ${JSON.stringify(item)}`);
    }
    jobs.push({
      name: item.name,
      conclusion: item.conclusion,
    });
  }
  return jobs;
}

export function verifyGreenNightly(
  nightlySha: string,
  runs: readonly WorkflowRun[],
  jobsByRunId: ReadonlyMap<number, readonly WorkflowJob[]>,
): NightlyVerification {
  const matching = runs.filter((run) => run.head_sha === nightlySha && run.status === 'completed');
  if (matching.length === 0) {
    return { ok: false, reason: `no completed nightly workflow run found for ${nightlySha}` };
  }
  let sawUnpublishedGreenRun = false;
  for (const run of matching) {
    if (run.conclusion !== 'success') continue;
    const jobs = jobsByRunId.get(run.id) ?? [];
    const publishJob = jobs.find((job) => job.name === NIGHTLY_PUBLISH_JOB_NAME || job.name === 'Publish nightly');
    if (publishJob?.conclusion === 'success') {
      return { ok: true, runId: run.id };
    }
    sawUnpublishedGreenRun = true;
  }
  if (sawUnpublishedGreenRun) {
    return {
      ok: false,
      reason: `nightly runs for ${nightlySha} did not complete "${NIGHTLY_PUBLISH_JOB_NAME}"`,
    };
  }
  return { ok: false, reason: `no green nightly run found for ${nightlySha}` };
}

function ghJson<T>(args: string[], parse: (raw: unknown) => T): T {
  const out = execFileSync('gh', args, { encoding: 'utf8' });
  return parse(JSON.parse(out));
}

function runVerifyNightly(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      repo: { type: 'string' },
      sha: { type: 'string' },
    },
  });
  if (!values.repo || !values.sha) {
    console.error('Usage: ci-nightly.ts verify-nightly --repo <owner/repo> --sha <sha>');
    process.exit(2);
  }
  const runs = ghJson(
    ['api', `repos/${values.repo}/actions/workflows/nightly.yml/runs?branch=main&head_sha=${values.sha}&status=completed&per_page=100`],
    parseWorkflowRuns,
  );
  const jobsByRunId = new Map<number, WorkflowJob[]>();
  for (const run of runs) {
    if (run.conclusion !== 'success') continue;
    const jobs = ghJson(['api', `repos/${values.repo}/actions/runs/${run.id}/jobs?per_page=100`], parseWorkflowJobs);
    jobsByRunId.set(run.id, jobs);
  }
  const verdict = verifyGreenNightly(values.sha, runs, jobsByRunId);
  if (!verdict.ok) {
    console.error(`Refusing release: ${verdict.reason}`);
    process.exit(1);
  }
  console.log(`Verified green nightly run ${verdict.runId} for ${values.sha}.`);
}

function runCli([command, ...rest]: string[]): void {
  if (command !== 'verify-nightly') {
    console.error(`Unknown command: ${command ?? '(none)'}`);
    process.exit(2);
  }
  runVerifyNightly(rest);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
