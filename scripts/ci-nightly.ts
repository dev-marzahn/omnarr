import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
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

export type NightlyDecision = {
  run: boolean;
  reason: string;
};

export type NightlyVerification = { ok: true; runId: number } | { ok: false; reason: string };

export type E2eScenarioKind = 'e2e' | 'ui' | 'screenshot';

export type E2eScenarioEntry = {
  scenario: string;
  kind: E2eScenarioKind;
};

export const NIGHTLY_PUBLISH_JOB_NAME = 'Publish nightly';

const RELEASE_TAG_PATTERN = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ANDROID_SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-p(\d+))?(?:-[0-9A-Za-z.-]+)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isE2eScenarioKind(value: unknown): value is E2eScenarioKind {
  return value === 'e2e' || value === 'ui' || value === 'screenshot';
}

function parseReleaseTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error('expected JSON array of releases');
  const tags: string[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.tagName !== 'string') {
      throw new Error(`invalid release entry: ${JSON.stringify(item)}`);
    }
    tags.push(item.tagName);
  }
  return tags;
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

export function selectPreviousRelease(tags: readonly string[], excludeTag?: string): string | undefined {
  return tags.find((tag) => RELEASE_TAG_PATTERN.test(tag) && tag !== excludeTag);
}

export function channelAndroidVersion(previousReleaseTag: string | undefined): string {
  if (!previousReleaseTag) return '0.0.1-p1';
  const match = ANDROID_SEMVER_PATTERN.exec(previousReleaseTag);
  if (!match) return '0.0.1-p1';
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const pre = match[4] ? Number(match[4]) : undefined;
  if (pre !== undefined) {
    return `${major}.${minor}.${patch}-p${Math.min(pre + 1, 98)}`;
  }
  return `${major}.${minor}.${patch + 1}-p1`;
}

export function shouldRunNightly(headSha: string, runs: readonly WorkflowRun[], options: { currentRunId?: number } = {}): NightlyDecision {
  const last = runs.find((run) => run.id !== options.currentRunId && run.status === 'completed' && run.conclusion !== 'cancelled');
  if (!last) return { run: true, reason: 'no prior completed nightly run on main' };
  if (last.head_sha === headSha) {
    return {
      run: false,
      reason: `main is still at ${headSha}, which the last nightly already ran on`,
    };
  }
  return {
    run: true,
    reason: `main moved from ${last.head_sha} to ${headSha}`,
  };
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
    const publishJob = jobs.find((job) => job.name === NIGHTLY_PUBLISH_JOB_NAME);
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

export function buildE2eMatrix(rawJson: string): E2eScenarioEntry[] {
  const parsed: unknown = JSON.parse(rawJson);
  if (!Array.isArray(parsed)) throw new Error('e2e --list output must be a JSON array');
  const entries: E2eScenarioEntry[] = [];
  for (const item of parsed) {
    if (!isRecord(item) || typeof item.scenario !== 'string' || !isE2eScenarioKind(item.kind)) {
      throw new Error(`invalid e2e scenario entry: ${JSON.stringify(item)}`);
    }
    if (item.scenario === 'stackUpgrade') continue;
    entries.push({ scenario: item.scenario, kind: item.kind });
  }
  if (entries.length === 0) throw new Error('e2e --list returned no scenarios');
  return entries;
}

function ghJson<T>(args: string[], parse: (raw: unknown) => T): T {
  const out = execFileSync('gh', args, { encoding: 'utf8' });
  return parse(JSON.parse(out));
}

function writeOutput(file: string | undefined, key: string, value: string): void {
  if (!file) return;
  appendFileSync(file, `${key}=${value}\n`);
}

function runPreviousRelease(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      exclude: { type: 'string' },
      'strip-v': { type: 'boolean', default: false },
    },
  });
  const tags = ghJson(['release', 'list', '--exclude-drafts', '--limit', '100', '--json', 'tagName'], parseReleaseTags);
  const selected = selectPreviousRelease(tags, values.exclude);
  if (!selected) return;
  console.log(values['strip-v'] ? selected.replace(/^v/, '') : selected);
}

function runChannelVersion(args: string[]): void {
  parseArgs({ args, options: {} });
  const tags = ghJson(['release', 'list', '--exclude-drafts', '--limit', '100', '--json', 'tagName'], parseReleaseTags);
  console.log(channelAndroidVersion(selectPreviousRelease(tags)));
}

function runShouldRunNightly(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      repo: { type: 'string' },
      sha: { type: 'string' },
      'run-id': { type: 'string' },
      'github-output': { type: 'string' },
    },
  });
  if (!values.repo || !values.sha) {
    console.error('Usage: ci-nightly.ts should-run-nightly --repo <owner/repo> --sha <sha>');
    process.exit(2);
  }
  const runs = ghJson(['api', `repos/${values.repo}/actions/workflows/nightly.yml/runs?branch=main&status=completed&per_page=20`], parseWorkflowRuns);
  const decision = shouldRunNightly(values.sha, runs, values['run-id'] ? { currentRunId: Number(values['run-id']) } : {});
  console.log(decision.reason);
  writeOutput(values['github-output'], 'run', String(decision.run));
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

function runE2eMatrix(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      'github-output': { type: 'string' },
    },
  });
  const raw = execFileSync(process.execPath, ['e2e/run.ts', '--list'], { encoding: 'utf8' });
  const matrix = JSON.stringify(buildE2eMatrix(raw));
  console.log(matrix);
  writeOutput(values['github-output'], 'matrix', matrix);
}

const COMMANDS: Record<string, (args: string[]) => void> = {
  'previous-release': runPreviousRelease,
  'channel-version': runChannelVersion,
  'should-run-nightly': runShouldRunNightly,
  'verify-nightly': runVerifyNightly,
  'e2e-matrix': runE2eMatrix,
};

function runCli(argv: string[]): void {
  const [command, ...rest] = argv;
  const handler = command ? COMMANDS[command] : undefined;
  if (!handler) {
    console.error(`Unknown command: ${command ?? '(none)'}`);
    process.exit(2);
  }
  handler(rest);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
