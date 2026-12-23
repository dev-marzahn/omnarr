import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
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

function isCheckoutStep(step: WorkflowStep): boolean {
  return Boolean(step.uses?.startsWith('actions/checkout@'));
}

function isInstallStep(step: WorkflowStep): boolean {
  return step.uses === './.github/actions/setup-workspace' || Boolean(step.run?.includes('bun install'));
}

type GithubContext = { sha?: string; event: Record<string, unknown> };

function evaluate(expression: string, github: GithubContext): unknown {
  const alternatives = expression.replace(/^\$\{\{|\}\}$/g, '').split('||');
  return alternatives.map((alternative) => readGithubPath(alternative.trim(), github)).find(Boolean);
}

function readGithubPath(path: string, github: GithubContext): unknown {
  if (!/^github(\.\w+)+$/.test(path)) throw new Error(`Unsupported workflow expression "${path}": only github paths joined by || can be evaluated`);
  return path.split('.').reduce(readKey, { github });
}

function readKey(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

function runStep(step: WorkflowStep, github: GithubContext, options: { cwd?: string; env?: NodeJS.ProcessEnv; stubs?: string } = {}): string {
  if (!step.run) throw new Error(`Step "${step.name ?? step.id}" runs no script`);
  const stepEnv = Object.fromEntries(
    Object.entries(step.env ?? {}).map(([name, value]) => [name, expectOptionalString(evaluate(String(value), github), name) ?? '']),
  );
  const result = spawnSync('bash', ['-e', '-c', `${options.stubs ?? ''}\n${step.run}`], {
    cwd: options.cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...options.env, ...stepEnv },
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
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
    expect(expectJobSteps(ci, 'ready')).toContainEqual({ run: 'bun run ready' });
  });

  describe('migration verification', () => {
    const step = expectJobSteps(ci, 'ready').find(({ run }) => run?.includes('convex-release verify'));
    if (!step?.if) throw new Error('ci.yml: missing conditional migration verification');
    const { if: condition } = step;

    it.each([
      { trigger: 'pull request', event: { pull_request: {} }, baseRef: 'main', base: 'origin/main' },
      { trigger: 'merge group', event: { merge_group: { base_sha: 'abc123' } }, baseRef: '', base: 'abc123' },
    ])('compares a $trigger with its base', ({ event, baseRef, base }) => {
      expect(evaluate(condition, { event })).toBeTruthy();
      const stdout = runStep(step, { event }, { env: { GITHUB_BASE_REF: baseRef }, stubs: `bunx() { printf '%s ' "$@"; }` });
      expect(stdout).toBe(`convex-release verify --base ${base}`);
    });

    it.each([
      { trigger: 'push', event: { before: 'abc123' } },
      { trigger: 'manual run', event: {} },
    ])('skips a $trigger', ({ event }) => {
      expect(evaluate(condition, { event })).toBeFalsy();
    });
  });

  describe('Android job', () => {
    const diff = expectJobSteps(ci, 'android-changes').find(({ id }) => id === 'diff');
    if (!diff) throw new Error('ci.yml: missing Android diff step');
    let repo: string;
    let start: string;
    let androidChange: string;
    let docsChange: string;

    function git(...args: string[]): string {
      const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
      return execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', ...args], { cwd: repo, encoding: 'utf8', env }).trim();
    }

    function commitFile(path: string): string {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), path);
      git('add', path);
      git('commit', '-qm', path);
      return git('rev-parse', 'HEAD');
    }

    function androidChanged(step: WorkflowStep, github: GithubContext): string {
      const outputFile = join(repo, 'output');
      writeFileSync(outputFile, '');
      runStep(step, github, { cwd: repo, env: { GITHUB_OUTPUT: outputFile } });
      return readFileSync(outputFile, 'utf8').trim();
    }

    beforeAll(() => {
      repo = mkdtempSync(join(tmpdir(), 'omnarr-ci-'));
      git('init', '-q');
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
