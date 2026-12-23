import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const workflowsDir = join(repoRoot, '.github', 'workflows');
const actionsDir = join(repoRoot, '.github', 'actions');

type WorkflowStep = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};

type WorkflowJob = {
  needs?: string[];
  if?: string;
  name?: string;
  uses?: string;
  steps?: WorkflowStep[];
};

type WorkflowDoc = {
  name: string;
  on: Record<string, unknown>;
  concurrency?: Record<string, unknown>;
  jobs: Record<string, WorkflowJob>;
};

type ActionDoc = {
  name: string;
  runs: {
    using: string;
    steps: WorkflowStep[];
  };
};

function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected mapping for ${label}`);
  }
  return value as Record<string, unknown>;
}

function expectOptionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`Expected string for ${label}`);
  return value;
}

function parseNeeds(raw: unknown, label: string): string[] | undefined {
  if (raw === undefined) return undefined;
  const needs: unknown[] = Array.isArray(raw) ? raw : [raw];
  return needs.map((need) => {
    if (typeof need !== 'string') throw new Error(`Expected job ids for ${label}`);
    return need;
  });
}

function parseStep(raw: unknown, label: string): WorkflowStep {
  const rec = expectRecord(raw, label);
  return {
    name: expectOptionalString(rec.name, `${label}.name`),
    id: expectOptionalString(rec.id, `${label}.id`),
    if: expectOptionalString(rec.if, `${label}.if`),
    uses: expectOptionalString(rec.uses, `${label}.uses`),
    run: expectOptionalString(rec.run, `${label}.run`),
    with: rec.with === undefined ? undefined : expectRecord(rec.with, `${label}.with`),
    env: rec.env === undefined ? undefined : expectRecord(rec.env, `${label}.env`),
  };
}

function parseSteps(raw: unknown, label: string): WorkflowStep[] {
  if (!Array.isArray(raw)) throw new Error(`Expected steps array for ${label}`);
  return raw.map((step, index) => parseStep(step, `${label}[${index}]`));
}

function loadWorkflow(fileName: string): WorkflowDoc {
  const path = join(workflowsDir, fileName);
  const rec = expectRecord(parse(readFileSync(path, 'utf8')), fileName);
  if (typeof rec.name !== 'string') throw new Error(`${fileName}: missing name`);
  const on = expectRecord(rec.on, `${fileName}.on`);
  const concurrency = rec.concurrency === undefined ? undefined : expectRecord(rec.concurrency, `${fileName}.concurrency`);
  const rawJobs = expectRecord(rec.jobs, `${fileName}.jobs`);
  const jobs: Record<string, WorkflowJob> = {};
  for (const [jobId, rawJob] of Object.entries(rawJobs)) {
    const jobRec = expectRecord(rawJob, `${fileName}.jobs.${jobId}`);
    jobs[jobId] = {
      needs: parseNeeds(jobRec.needs, `${fileName}.jobs.${jobId}.needs`),
      if: expectOptionalString(jobRec.if, `${fileName}.jobs.${jobId}.if`),
      name: expectOptionalString(jobRec.name, `${fileName}.jobs.${jobId}.name`),
      uses: expectOptionalString(jobRec.uses, `${fileName}.jobs.${jobId}.uses`),
      steps: jobRec.steps === undefined ? undefined : parseSteps(jobRec.steps, `${fileName}.jobs.${jobId}.steps`),
    };
  }
  return { name: rec.name, on, concurrency, jobs };
}

function loadAction(actionName: string): ActionDoc {
  const path = join(actionsDir, actionName, 'action.yml');
  if (!existsSync(path)) throw new Error(`Missing composite action: ${path}`);
  const rec = expectRecord(parse(readFileSync(path, 'utf8')), actionName);
  if (typeof rec.name !== 'string') throw new Error(`${actionName}: missing name`);
  const runs = expectRecord(rec.runs, `${actionName}.runs`);
  if (typeof runs.using !== 'string') throw new Error(`${actionName}.runs.using: expected string`);
  const steps = parseSteps(runs.steps, `${actionName}.runs.steps`);
  return { name: rec.name, runs: { using: runs.using, steps } };
}

function listWorkflowFiles(): string[] {
  return readdirSync(workflowsDir)
    .filter((entry) => entry.endsWith('.yml') || entry.endsWith('.yaml'))
    .sort();
}

function expectJob(workflow: WorkflowDoc, jobId: string): WorkflowJob {
  const job = workflow.jobs[jobId];
  if (!job) throw new Error(`Workflow "${workflow.name}" is missing job "${jobId}"`);
  return job;
}

function expectJobSteps(workflow: WorkflowDoc, jobId: string): WorkflowStep[] {
  const job = expectJob(workflow, jobId);
  if (!job.steps) throw new Error(`Workflow "${workflow.name}" job "${jobId}" has no steps`);
  return job.steps;
}

function jobsSkippedWithout(workflow: WorkflowDoc, jobId: string): string[] {
  const waiting = Object.entries(workflow.jobs).filter(([, job]) => job.if === undefined && job.needs?.includes(jobId));
  return [...new Set(waiting.flatMap(([id]) => [id, ...jobsSkippedWithout(workflow, id)]))];
}

function publishingJobs(workflow: WorkflowDoc): string[] {
  return Object.entries(workflow.jobs)
    .filter(([, job]) => job.uses?.includes('/publish-prerelease.yml@') || job.steps?.flatMap(expandStepRuns).some((run) => run.includes('imagetools create')))
    .map(([id]) => id);
}

function extractScriptRefs(runScript: string): string[] {
  const refs = new Set<string>();
  const pattern = /\b((?:scripts|e2e)\/[A-Za-z0-9._/-]+\.ts)\b/g;
  for (const match of runScript.matchAll(pattern)) {
    refs.add(match[1]!);
  }
  return [...refs];
}

function expandStepRuns(step: WorkflowStep): string[] {
  if (step.run) return [step.run];
  if (step.uses?.startsWith('./.github/actions/')) {
    const actionName = step.uses.slice('./.github/actions/'.length);
    const action = loadAction(actionName);
    return action.runs.steps.flatMap(expandStepRuns);
  }
  return [];
}

function collectPackageImports(scriptAbsPath: string, visited = new Set<string>()): string[] {
  if (visited.has(scriptAbsPath)) return [];
  visited.add(scriptAbsPath);
  const source = readFileSync(scriptAbsPath, 'utf8');
  const packages: string[] = [];
  const importPattern = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(importPattern)) {
    const specifier = match[1]!;
    if (specifier.startsWith('node:')) continue;
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const target = resolve(dirname(scriptAbsPath), specifier);
      if (existsSync(target)) {
        packages.push(...collectPackageImports(target, visited));
      }
      continue;
    }
    packages.push(specifier);
  }
  return packages;
}

function androidBuildTasks(steps: WorkflowStep[]): string[] {
  const build = steps.find((step) => step.uses === './.github/actions/build-android-apk');
  const tasks = expectOptionalString(build?.with?.tasks, 'build-android-apk tasks') ?? '';
  return tasks.split(/\s+/);
}

function workspacesWithTests(): string[] {
  const { workspaces }: { workspaces: string[] } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const manifests = globSync(
    workspaces.map((workspace) => `${workspace}/package.json`),
    { cwd: repoRoot },
  );
  return manifests
    .filter((manifest) => {
      const { scripts }: { scripts?: Record<string, string> } = JSON.parse(readFileSync(join(repoRoot, manifest), 'utf8'));
      return scripts?.test !== undefined;
    })
    .map(dirname)
    .sort();
}

function isCheckoutStep(step: WorkflowStep): boolean {
  return Boolean(step.uses?.startsWith('actions/checkout@'));
}

function isInstallStep(step: WorkflowStep): boolean {
  return step.uses === './.github/actions/setup-workspace' || Boolean(step.run?.includes('bun install'));
}

type GithubContext = { sha?: string; event: Record<string, unknown> };
type JobOutputs = Record<string, { outputs: Record<string, string> }>;
type ExpressionContexts = { github?: GithubContext; needs?: JobOutputs; steps?: JobOutputs; secrets?: Record<string, string> };

function evaluate(expression: string, contexts: ExpressionContexts): unknown {
  const alternatives = expression.replace(/^\$\{\{|\}\}$/g, '').split('||');
  return alternatives.map((alternative) => readContextPath(alternative.trim(), contexts)).find(Boolean);
}

function readContextPath(path: string, contexts: ExpressionContexts): unknown {
  if (!/^(github|needs|steps|secrets)(\.[\w-]+)+$/.test(path)) {
    throw new Error(`Unsupported workflow expression "${path}": only github, needs, steps and secrets paths joined by || can be evaluated`);
  }
  return path.split('.').reduce(readKey, contexts);
}

function readKey(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

type StepOptions = { cwd?: string; env?: NodeJS.ProcessEnv; stubs?: string };

function runStep(step: WorkflowStep, contexts: ExpressionContexts, options: StepOptions = {}): string {
  const label = step.name ?? step.id;
  if (!step.run) throw new Error(`Step "${label}" runs no script`);
  const stepEnv = Object.fromEntries(
    Object.entries(step.env ?? {}).map(([name, value]) => [name, expectOptionalString(evaluate(String(value), contexts), name) ?? '']),
  );
  const result = spawnSync('bash', ['-e', '-c', `${options.stubs ?? ''}\n${step.run}`], {
    cwd: options.cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...options.env, ...stepEnv },
  });
  if (result.status !== 0) throw new Error(`Step "${label}" exited with ${result.status}:\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
}

function runGit(cwd: string, ...args: string[]): string {
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  return execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', ...args], { cwd, encoding: 'utf8', env }).trim();
}

describe('ci.yml', () => {
  const ci = loadWorkflow('ci.yml');

  it('reports both required checks on pull requests, merge groups, pushes to main and manual runs', () => {
    expect(ci.on).toEqual({ push: { branches: ['main'] }, pull_request: null, merge_group: null, workflow_dispatch: null });
    const required = [expectJob(ci, 'ready'), expectJob(ci, 'ports')];
    expect(required.map(({ name, if: condition, needs }) => ({ name, condition, needs }))).toEqual([
      { name: 'Build, check, unit tests' },
      { name: 'No client WebUI port published' },
    ]);
  });

  it('expects test results from every workspace that `bun run ready` tests', () => {
    const flakyTests = expectJobSteps(ci, 'ready').find(({ uses }) => uses?.startsWith('dev-marzahn/conventions/.github/flaky-tests@'));
    expect(flakyTests?.with?.run).toMatch(/^bun run ready /);
    const packages = expectOptionalString(flakyTests?.with?.packages, 'flaky-tests packages');
    expect(packages?.trim().split('\n').sort()).toEqual(workspacesWithTests());
  });

  describe('migration verification', () => {
    const step = expectJobSteps(ci, 'ready').find(({ run }) => run?.includes('convex-release verify'));
    if (!step?.if) throw new Error('ci.yml: missing conditional migration verification');
    const { if: condition } = step;

    it.each([
      { trigger: 'pull request', event: { pull_request: {} }, baseRef: 'main', base: 'origin/main' },
      { trigger: 'merge group', event: { merge_group: { base_sha: 'abc123' } }, baseRef: '', base: 'abc123' },
    ])('compares a $trigger with its base', ({ event, baseRef, base }) => {
      expect(evaluate(condition, { github: { event } })).toBeTruthy();
      const stdout = runStep(step, { github: { event } }, { env: { GITHUB_BASE_REF: baseRef }, stubs: `bunx() { printf '%s ' "$@"; }` });
      expect(stdout).toBe(`convex-release verify --base ${base}`);
    });

    it.each([
      { trigger: 'push', event: { before: 'abc123' } },
      { trigger: 'manual run', event: {} },
    ])('skips a $trigger', ({ event }) => {
      expect(evaluate(condition, { github: { event } })).toBeFalsy();
    });
  });

  describe('Android job', () => {
    const diff = expectJobSteps(ci, 'android-changes').find(({ id }) => id === 'diff');
    if (!diff) throw new Error('ci.yml: missing Android diff step');
    let repo: string;
    let start: string;
    let androidChange: string;
    let docsChange: string;

    function commitFile(path: string): string {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), path);
      runGit(repo, 'add', path);
      runGit(repo, 'commit', '-qm', path);
      return runGit(repo, 'rev-parse', 'HEAD');
    }

    function androidChanged(step: WorkflowStep, github: GithubContext): string {
      const outputFile = join(repo, 'output');
      writeFileSync(outputFile, '');
      runStep(step, { github }, { cwd: repo, env: { GITHUB_OUTPUT: outputFile } });
      return readFileSync(outputFile, 'utf8').trim();
    }

    beforeAll(() => {
      repo = mkdtempSync(join(tmpdir(), 'omnarr-ci-'));
      runGit(repo, 'init', '-q');
      start = commitFile('README.md');
      androidChange = commitFile('apps/android/build.gradle.kts');
      docsChange = commitFile('CONTRIBUTING.md');
    });

    afterAll(() => rmSync(repo, { recursive: true, force: true }));

    it.each([
      { trigger: 'pull request', github: (base: string, head: string) => ({ event: { pull_request: { base: { sha: base }, head: { sha: head } } } }) },
      { trigger: 'merge group', github: (base: string, head: string) => ({ sha: head, event: { merge_group: { base_sha: base } } }) },
      { trigger: 'push', github: (base: string, head: string) => ({ sha: head, event: { before: base } }) },
    ])('runs for a $trigger only when apps/android differs from its base', ({ github }) => {
      expect(androidChanged(diff, github(start, androidChange))).toBe('changed=true');
      expect(androidChanged(diff, github(androidChange, docsChange))).toBe('changed=false');
    });

    it.each([
      { trigger: 'manual run', event: {} },
      { trigger: 'first push of a branch', event: { before: '0'.repeat(40) } },
    ])('always runs for a $trigger, which has no base', ({ event }) => {
      expect(androidChanged(diff, { sha: docsChange, event })).toBe('changed=true');
    });
  });
});

it.each([
  { file: 'release-build.yml', jobId: 'release', pullRequest: null },
  { file: 'size.yml', jobId: 'pr-size', pullRequest: { types: ['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled'] } },
])('$file runs its check for every pull request and merge group, with no condition that could skip it', ({ file, jobId, pullRequest }) => {
  const workflow = loadWorkflow(file);
  expect(workflow.on).toEqual({ pull_request: pullRequest, merge_group: null });
  const { name, if: condition, needs } = expectJob(workflow, jobId);
  expect({ name, condition, needs }).toEqual({});
});

describe('release.yml', () => {
  const release = loadWorkflow('release.yml');
  const resolveNightly = expectJobSteps(release, 'preflight').find(({ id }) => id === 'nightly');
  if (!resolveNightly) throw new Error('release.yml: missing nightly step');
  const releaseSteps = expectJobSteps(release, 'release').filter(({ run }) => run);
  const seedFiles = ['compose.yml', 'compose.vpn.yml', 'compose.vpn.merged.yml', '.env.example', 'cliff.toml', 'scripts/package.json'];
  const seedScripts = ['pin-images', 'merge-vpn-compose', 'check-ports'].map((name) => `scripts/${name}.ts`);
  let seed: string;
  let root: string;
  let origin: string;
  let nightly: string;

  type Digests = Record<'omnarr-backend' | 'omnarr-worker' | 'omnarr-web', string>;

  function digestsOf(character: string): Digests {
    const digest = (image: number) => `sha256:${character.repeat(63)}${image}`;
    return { 'omnarr-backend': digest(1), 'omnarr-worker': digest(2), 'omnarr-web': digest(3) };
  }

  function imageTagsOf(version: string, digests: Digests): string[] {
    return Object.entries(digests).map(([name, digest]) => `ghcr.io/dev-marzahn/${name}:${version} ghcr.io/dev-marzahn/${name}@${digest}`);
  }

  function pinsOf(version: string, digests: Digests): string[] {
    return Object.entries(digests)
      .map(([name, digest]) => `ghcr.io/dev-marzahn/${name}:${version}@${digest}`)
      .sort();
  }

  function omnarrImages(compose: string): string[] {
    return [...new Set(compose.match(/ghcr\.io\/dev-marzahn\/omnarr-\S+/g))].sort();
  }

  function refs(): Record<string, string> {
    const lines = runGit(origin, 'for-each-ref', '--format=%(refname) %(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)');
    return Object.fromEntries(lines.split('\n').map((line) => line.split(' ')));
  }

  function checkout(ref: string): string {
    const workspace = mkdtempSync(join(root, 'checkout-'));
    runGit(root, 'clone', '-q', '--no-checkout', origin, workspace);
    runGit(workspace, 'switch', '-q', '--detach', ref);
    symlinkSync(join(repoRoot, 'scripts', 'node_modules'), join(workspace, 'scripts', 'node_modules'));
    return workspace;
  }

  function mergeToMain(subject: string): string {
    const sha = runGit(origin, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', subject);
    runGit(origin, 'update-ref', 'refs/heads/main', sha);
    return sha;
  }

  function publishNightly(subject: string): string {
    const sha = mergeToMain(subject);
    runGit(origin, 'tag', '--force', 'nightly', sha);
    return sha;
  }

  function runSteps(version: string, steps: WorkflowStep[], ref: string, digests: Digests, stubs: string) {
    const workspace = checkout(ref);
    const temp = mkdtempSync(join(root, 'temp-'));
    const stepOutputs: JobOutputs = {};
    const contexts: ExpressionContexts = { needs: { build: { outputs: digests } }, steps: stepOutputs, secrets: { GITHUB_TOKEN: 'token' } };
    for (const step of steps) {
      const outputFile = join(temp, 'output');
      writeFileSync(outputFile, '');
      const env = {
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GITHUB_OUTPUT: outputFile,
        GITHUB_REPOSITORY: 'dev-marzahn/omnarr',
        REGISTRY: 'ghcr.io/dev-marzahn',
        RUNNER_TEMP: temp,
        VERSION: version,
      };
      runStep(step, contexts, { cwd: workspace, env, stubs });
      const outputs = readFileSync(outputFile, 'utf8').trim().split('\n');
      if (step.id) stepOutputs[step.id] = { outputs: Object.fromEntries(outputs.map((line) => line.split('='))) };
    }
    return { workspace, temp, stepOutputs };
  }

  function preflight(version: string): string {
    const { stepOutputs } = runSteps(version, [resolveNightly!], 'origin/main', digestsOf('0'), 'node() { :; }');
    return stepOutputs.nightly!.outputs.sha!;
  }

  function pushedImageTags(): string[] {
    return readFileSync(join(root, 'image-tags'), 'utf8').split('\n').filter(Boolean);
  }

  function runRelease(version: string, digests: Digests) {
    writeFileSync(join(root, 'image-tags'), '');
    const stubs = `
      node() { [ "$1" = scripts/check-ports.ts ] || command node "$@"; }
      gh() { printf '%s\\n' "$@" > "$RUNNER_TEMP/gh-args"; }
      bunx() { echo "changes in \${@: -1}"; }
      docker() { if [ "$1" = buildx ]; then echo "$5 $6" >> '${join(root, 'image-tags')}'; fi; }
    `;
    const { workspace, temp } = runSteps(version, releaseSteps, preflight(version), digests, stubs);
    const read = (directory: string, file: string) => readFileSync(join(directory, file), 'utf8');
    const ghArgs = read(temp, 'gh-args').trim().split('\n');
    const composeAssets = ghArgs.filter((arg) => arg.startsWith('compose.'));
    return {
      prerelease: ghArgs.includes('--prerelease'),
      composeAssets: Object.fromEntries(composeAssets.map((file) => [file, omnarrImages(read(workspace, file))])),
      notes: read(temp, 'notes.md'),
      imageTags: pushedImageTags(),
    };
  }

  function committedImages(sha: string): string[][] {
    return ['compose.yml', 'compose.vpn.merged.yml'].map((file) => omnarrImages(runGit(origin, 'show', `${sha}:${file}`)));
  }

  function createOrigin(): void {
    root = mkdtempSync(join(tmpdir(), 'omnarr-release-'));
    origin = join(root, 'origin.git');
    runGit(root, 'clone', '-q', '--bare', seed, origin);
    nightly = publishNightly('feat: first');
  }

  function removeOrigin(): void {
    rmSync(root, { recursive: true, force: true });
  }

  beforeAll(() => {
    seed = mkdtempSync(join(tmpdir(), 'omnarr-release-seed-'));
    mkdirSync(join(seed, 'scripts'));
    for (const file of [...seedFiles, ...seedScripts]) copyFileSync(join(repoRoot, file), join(seed, file));
    writeFileSync(join(seed, '.gitignore'), 'node_modules\n');
    runGit(seed, 'init', '-q', '-b', 'main');
    runGit(seed, 'add', '.');
    runGit(seed, 'commit', '-qm', 'Release 100.0.2');
    runGit(seed, 'tag', 'v100.0.2');
    runGit(seed, 'branch', 'release');
  });

  afterAll(() => rmSync(seed, { recursive: true, force: true }));

  describe('a pre-release and two stable releases in a row', () => {
    function releaseFromNightly(version: string, digests: Digests) {
      const promoted = nightly;
      const later = mergeToMain('feat: after the nightly');
      const before = refs();
      const published = runRelease(version, digests);
      return { promoted, later, before, published, after: refs() };
    }

    let prerelease: ReturnType<typeof releaseFromNightly>;
    let first: ReturnType<typeof releaseFromNightly>;
    let second: ReturnType<typeof releaseFromNightly>;

    beforeAll(() => {
      createOrigin();
      prerelease = releaseFromNightly('100.0.3-p1', digestsOf('c'));
      nightly = publishNightly('feat: after the pre-release');
      first = releaseFromNightly('100.0.3', digestsOf('a'));
      nightly = publishNightly('feat: second');
      second = releaseFromNightly('100.0.4', digestsOf('b'));
      nightly = publishNightly('feat: after both');
    }, 20_000);

    afterAll(removeOrigin);

    it('the pre-release publishes its pinned compose files and leaves main and release alone', () => {
      const { promoted, before, published, after } = prerelease;
      const pins = pinsOf('100.0.3-p1', digestsOf('c'));
      expect(after).toEqual({ ...before, 'refs/tags/v100.0.3-p1': promoted });
      expect(published.prerelease).toBe(true);
      expect(published.composeAssets).toEqual({ 'compose.yml': pins, 'compose.vpn.yml': [], 'compose.vpn.merged.yml': pins });
      expect(published.notes).toContain('changes in v100.0.2..HEAD');
    });

    it('the first pushes its tag on the nightly commit and the pinned compose files on release, and leaves main alone', () => {
      const { promoted, later, before, published, after } = first;
      const { 'refs/heads/release': releaseTip, ...otherRefs } = after;
      const pins = pinsOf('100.0.3', digestsOf('a'));
      expect(otherRefs).toEqual({
        'refs/heads/main': later,
        'refs/tags/nightly': promoted,
        'refs/tags/v100.0.2': before['refs/tags/v100.0.2'],
        'refs/tags/v100.0.3-p1': before['refs/tags/v100.0.3-p1'],
        'refs/tags/v100.0.3': promoted,
      });
      expect(runGit(origin, 'tag', '--merged', later).split('\n')).toContain('v100.0.3');
      expect(runGit(origin, 'log', '-1', '--format=%P', releaseTip!)).toBe(`${before['refs/heads/release']} ${promoted}`);
      expect(runGit(origin, 'diff', '--name-only', promoted, releaseTip!).split('\n')).toEqual(['compose.vpn.merged.yml', 'compose.yml']);
      expect(committedImages(releaseTip!)).toEqual([pins, pins]);
      expect(published.prerelease).toBe(false);
      expect(published.composeAssets).toEqual({ 'compose.yml': pins, 'compose.vpn.yml': [], 'compose.vpn.merged.yml': pins });
      expect(published.notes).toContain('changes in v100.0.2..HEAD');
      expect(published.notes).toContain(pins.map((pin) => `- ${pin}`).join('\n'));
      expect(published.imageTags).toEqual(imageTagsOf('100.0.3', digestsOf('a')));
    });

    it('the second follows, though main never got the first one’s release commit', () => {
      const { promoted, later, before, published, after } = second;
      const pins = pinsOf('100.0.4', digestsOf('b'));
      expect(after).toMatchObject({ 'refs/heads/main': later, 'refs/tags/v100.0.4': promoted });
      expect(runGit(origin, 'log', '-1', '--format=%P', 'release')).toBe(`${before['refs/heads/release']} ${promoted}`);
      expect(committedImages('release')).toEqual([pins, pins]);
      expect(published.composeAssets).toEqual({ 'compose.yml': pins, 'compose.vpn.yml': [], 'compose.vpn.merged.yml': pins });
      expect(published.notes).toContain('changes in v100.0.3..HEAD');
    });

    it.each([
      { version: '100.0.4', pushed: digestsOf('b'), previous: 'v100.0.3' },
      { version: '100.0.3', pushed: digestsOf('a'), previous: 'v100.0.2' },
      { version: '100.0.3-p1', pushed: digestsOf('c'), previous: 'v100.0.2' },
    ])('a rerun of $version finishes it from its own commit and pins, past newer nightlies and rebuilt images', ({ version, pushed, previous }) => {
      const before = refs();
      const pins = pinsOf(version, pushed);

      const { composeAssets, notes, imageTags } = runRelease(version, digestsOf('d'));

      expect(refs()).toEqual(before);
      expect(composeAssets).toEqual({ 'compose.yml': pins, 'compose.vpn.yml': [], 'compose.vpn.merged.yml': pins });
      expect(imageTags).toEqual(imageTagsOf(version, pushed));
      expect(notes).toContain(`changes in ${previous}..HEAD`);
    });
  });

  describe('a refused release', () => {
    beforeEach(createOrigin);

    afterEach(removeOrigin);

    it('a nightly that lacks the last stable release is refused', () => {
      runGit(origin, 'tag', 'v100.0.3', mergeToMain('fix: released past the nightly'));
      expect(() => preflight('100.0.4')).toThrow(`${nightly} does not contain the last stable release, v100.0.3`);
    });

    it('a refused push moves neither the tag nor release, and tags no image', () => {
      writeFileSync(join(origin, 'hooks', 'update'), '#!/bin/sh\n[ "$1" != refs/heads/release ]\n', { mode: 0o755 });
      const before = refs();
      expect(() => runRelease('100.0.3', digestsOf('a'))).toThrow('neither v100.0.3 nor the release branch moved');
      expect(refs()).toEqual(before);
      expect(pushedImageTags()).toEqual([]);
    });
  });
});

describe('workflow invariants', () => {
  it('every job using a local composite action checks out the repo first', () => {
    for (const fileName of listWorkflowFiles()) {
      const workflow = loadWorkflow(fileName);
      for (const [jobId, job] of Object.entries(workflow.jobs)) {
        if (!job.steps) continue;
        let checkedOut = false;
        for (const step of job.steps) {
          if (isCheckoutStep(step)) {
            checkedOut = true;
            continue;
          }
          if (step.uses?.startsWith('./.github/actions/')) {
            const actionName = step.uses.slice('./.github/actions/'.length);
            expect(existsSync(join(actionsDir, actionName, 'action.yml')), `${fileName} ${jobId}: missing ${step.uses}`).toBe(true);
            expect(checkedOut, `${fileName} job "${jobId}" uses ${step.uses} before actions/checkout`).toBe(true);
          }
        }
      }
    }
  });

  it('every job running a script with a package import installs workspace dependencies first', () => {
    for (const fileName of listWorkflowFiles()) {
      const workflow = loadWorkflow(fileName);
      for (const [jobId, job] of Object.entries(workflow.jobs)) {
        if (!job.steps) continue;
        let installed = false;
        for (const step of job.steps) {
          if (isInstallStep(step)) {
            installed = true;
            continue;
          }
          for (const runScript of expandStepRuns(step)) {
            for (const scriptRel of extractScriptRefs(runScript)) {
              const scriptAbs = join(repoRoot, scriptRel);
              expect(existsSync(scriptAbs), `${fileName} ${jobId}: referenced script ${scriptRel} does not exist`).toBe(true);
              const packageImports = collectPackageImports(scriptAbs);
              if (packageImports.length > 0) {
                expect(
                  installed,
                  `${fileName} job "${jobId}" runs ${scriptRel} (imports ${packageImports.join(', ')}) without setup-workspace or bun install`,
                ).toBe(true);
              }
            }
          }
        }
      }
    }
  });

  it('nightly.yml checks out github.sha (never ref: main), has no dispatch inputs, and enforces main', () => {
    const nightly = loadWorkflow('nightly.yml');
    expect(nightly.on.workflow_dispatch).toBeNull();

    for (const [jobId, job] of Object.entries(nightly.jobs)) {
      if (!job.steps) continue;
      for (const step of job.steps) {
        if (isCheckoutStep(step)) {
          expect(step.with?.ref, `nightly.yml job "${jobId}" must not check out ref: main`).not.toBe('main');
        }
      }
    }

    const planSteps = expectJobSteps(nightly, 'plan');
    expect(planSteps[0]?.run).toContain('refs/heads/main');
  });

  it('never moves rolling image tags if asset upload or prerelease publication fails', () => {
    for (const channel of ['canary', 'nightly']) {
      const workflow = loadWorkflow(`${channel}.yml`);
      expect(workflow.concurrency?.['cancel-in-progress']).toBe(false);
      const assets = expectJobSteps(workflow, 'assets').flatMap(expandStepRuns);
      expect(assets.some((run) => run.includes('scripts/check-ports.ts'))).toBe(true);
      expect(expectJob(workflow, 'publish').needs).toContain('assets');
      expect(publishingJobs(workflow)).toEqual(['publish', 'tag-images']);
      const tags = expectJob(workflow, 'tag-images');
      expect(tags.steps?.find((step) => step.uses === './.github/actions/tag-channel-images')?.with?.channel).toBe(channel);
      expect(tags.needs).toContain('publish');
      expect(tags.if).toBeUndefined();
    }
  });

  it.each(['canary.yml', 'nightly.yml'])('%s publishes and tags nothing unless the walk through the TV app passed', (fileName) => {
    const workflow = loadWorkflow(fileName);
    expect(jobsSkippedWithout(workflow, 'tv-walk')).toEqual(expect.arrayContaining(publishingJobs(workflow)));
  });

  it('a canary of another branch only walks through the TV app, in a queue of its own', () => {
    const canary = loadWorkflow('canary.yml');
    expect(expectJob(canary, 'version').if).toBe("github.ref == 'refs/heads/main'");
    const mainOnly = ['version', ...jobsSkippedWithout(canary, 'version')];
    expect(Object.keys(canary.jobs).filter((id) => !mainOnly.includes(id))).toEqual(['tv-walk']);
    expect(canary.concurrency?.group).toBe('canary-${{ github.ref }}');
  });

  it('restores only successful pushes and warns when a new tag has no prior digest', () => {
    const script = loadAction('tag-channel-images').runs.steps.find((step) => step.run)?.run;
    if (!script) throw new Error('Missing tag script');
    const old = `sha256:${'a'.repeat(64)}`;
    const next = `sha256:${'b'.repeat(64)}`;
    const images = ['backend', 'worker', 'web'].map((name) => `${name}:canary@${next}`);
    const registry = `
      git() { printf 'abc refs/tags/canary\\n'; }
      docker() {
        case "$3" in
          inspect)
            if [[ $4 == worker:canary ]]; then
              printf 'ERROR: worker:canary: not found\\n' >&2
              return 1
            fi
            printf '%s\\n' "$OLD"
            ;;
          create)
            printf '%s %s\\n' "$5" "$6"
            [[ $6 != web@"$NEXT" ]]
            ;;
          *) return 1 ;;
        esac
      }
    `;
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', registry + script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, OLD: old, NEXT: next, CHANNEL: 'canary', GITHUB_SHA: 'abc', IMAGES: JSON.stringify(images) },
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout.trim().split('\n')).toEqual([
      `backend:canary backend@${next}`,
      `worker:canary worker@${next}`,
      ...Array(3).fill(`web:canary web@${next}`),
      `backend:canary backend@${old}`,
      '::warning::worker:canary had no previous digest to restore',
    ]);
  });

  it('a finished canary or nightly starts the retry, under the name each has', () => {
    const channels = ['canary.yml', 'nightly.yml'].map((fileName) => loadWorkflow(fileName).name);
    expect(loadWorkflow('retry.yml').on).toEqual({ workflow_run: { workflows: channels, types: ['completed'] } });
  });

  it('both channels build, walk and publish with the same tagged workflow release', () => {
    const shared = 'dev-marzahn/conventions/.github/workflows';
    const pin = expectJob(loadWorkflow('canary.yml'), 'version').uses?.split('@')[1];
    expect(pin).toMatch(/^\d+\.\d+\.\d+$/);
    for (const channel of ['canary', 'nightly']) {
      const workflow = loadWorkflow(`${channel}.yml`);
      expect(expectJob(workflow, 'version').uses).toBe(`${shared}/prerelease-version.yml@${pin}`);
      expect(expectJob(workflow, 'tv-walk').uses).toBe(`${shared}/smoke.yml@${pin}`);
      expect(expectJob(workflow, 'publish').uses).toBe(`${shared}/publish-prerelease.yml@${pin}`);
    }
  });

  it('the APK build gets the signing passwords, and no step after it does', () => {
    const secretEnv = (names: string[]) => Object.fromEntries(names.map((name) => [name, `\${{ secrets.${name} }}`]));
    const passwords = ['ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'];
    for (const fileName of ['canary.yml', 'nightly.yml', 'release.yml']) {
      const steps = expectJobSteps(loadWorkflow(fileName), 'build-android');
      const signedSteps = steps.filter((step) => JSON.stringify(step).includes('secrets.ANDROID_'));
      expect(
        signedSteps.map((step) => [step.uses?.split('@')[0], step.env]),
        fileName,
      ).toEqual([
        ['dev-marzahn/conventions/.github/android-signing', secretEnv(['ANDROID_KEYSTORE_BASE64', ...passwords])],
        ['./.github/actions/build-android-apk', secretEnv(passwords)],
      ]);
    }
  });

  it("the nightly's Android failure report reads the JUnit results of the unit-test task the build runs", () => {
    const steps = expectJobSteps(loadWorkflow('nightly.yml'), 'build-android');
    const unitTestTasks = androidBuildTasks(steps).filter((task) => /^test\w+UnitTest$/.test(task));
    expect(unitTestTasks).toHaveLength(1);
    const report = steps.find((step) => step.uses === './.github/actions/report-nightly-failure');
    expect(report?.with?.['junit-dir']).toBe(`apps/android/app/build/test-results/${unitTestTasks[0]}`);
  });

  it.each(['nightly.yml', 'release.yml'])('%s runs typed detekt on the release variant in the build that makes the APK', (fileName) => {
    const tasks = androidBuildTasks(expectJobSteps(loadWorkflow(fileName), 'build-android'));
    expect(tasks).toEqual(expect.arrayContaining(['detektNonDebug', 'assembleRelease']));
  });

  it('nightly.yml keys Playwright install on matrix.kind only and all release/channel workflows share build steps', () => {
    const nightly = loadWorkflow('nightly.yml');
    const e2eSteps = expectJobSteps(nightly, 'e2e');
    const playwrightStep = e2eSteps.find((step) => step.run?.includes('playwright install'));
    if (!playwrightStep) throw new Error('nightly.yml e2e job is missing playwright install step');
    expect(playwrightStep.if).toBe("matrix.kind == 'ui' || matrix.kind == 'screenshot'");

    for (const fileName of ['canary.yml', 'nightly.yml', 'release.yml']) {
      const workflow = loadWorkflow(fileName);
      expect(expectJob(workflow, 'build').uses).toBe('./.github/workflows/_build-images.yml');
      const androidSteps = expectJobSteps(workflow, 'build-android');
      expect(androidSteps.some((step) => step.uses === './.github/actions/build-android-apk')).toBe(true);
    }
  });
});
