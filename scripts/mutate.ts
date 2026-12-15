import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface MutationRun {
  readonly workspace: string;
  readonly files: readonly string[];
}

export interface CommandInvocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

export type CommandRunner = (invocation: CommandInvocation) => number;

const MUTATABLE_SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const DECLARATION_FILE = /\.d\.ts$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasPackageScript(dir: string, scriptName: string): boolean {
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) return false;
  const parsed: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.scripts)) return false;
  return typeof parsed.scripts[scriptName] === 'string';
}

function findOwningWorkspace(repoRoot: string, repoRelPath: string): string | undefined {
  if (repoRelPath.startsWith('e2e/')) return undefined;
  let dir = dirname(resolve(repoRoot, repoRelPath));
  while (dir !== repoRoot) {
    if (hasPackageScript(dir, 'test')) return relative(repoRoot, dir);
    dir = dirname(dir);
  }
  return undefined;
}

function toRepoRelative(repoRoot: string, rawPath: string): string | undefined {
  const trimmed = rawPath.trim();
  if (isAbsolute(trimmed)) return undefined;
  const absolute = resolve(repoRoot, trimmed);
  const rel = relative(repoRoot, absolute);
  if (rel.startsWith('../')) return undefined;
  if (!MUTATABLE_SOURCE.test(rel) || DECLARATION_FILE.test(rel)) return undefined;
  if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) return undefined;
  return rel;
}

export function planMutationRuns(rawFiles: string | undefined, repoRoot: string): MutationRun[] {
  if (rawFiles === undefined) return [];
  const resolvedRoot = resolve(repoRoot);
  const grouped = new Map<string, Set<string>>();

  for (const entry of rawFiles.split(',')) {
    const rel = toRepoRelative(resolvedRoot, entry);
    if (rel === undefined) continue;
    const owner = findOwningWorkspace(resolvedRoot, rel);
    if (owner === undefined) continue;
    const workspaceFile = rel.slice(owner.length + 1);
    const files = grouped.get(owner) ?? new Set<string>();
    files.add(workspaceFile);
    grouped.set(owner, files);
  }

  return [...grouped.entries()].toSorted(([a], [b]) => a.localeCompare(b)).map(([workspace, files]) => ({ workspace, files: [...files].toSorted() }));
}

function defaultRunner(invocation: CommandInvocation): number {
  const result = spawnSync(invocation.command, invocation.args, { cwd: invocation.cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function runMutationPlans(plans: readonly MutationRun[], repoRoot: string, run: CommandRunner = defaultRunner): number {
  const strykerBin = join(repoRoot, 'node_modules', '.bin', 'stryker');
  const configFile = join(repoRoot, 'stryker.config.json');

  for (const plan of plans) {
    const cwd = join(repoRoot, plan.workspace);
    if (hasPackageScript(cwd, 'prepare:types')) {
      const prepareCode = run({ command: 'bun', args: ['run', 'prepare:types'], cwd });
      if (prepareCode !== 0) return prepareCode;
    }
    const code = run({ command: strykerBin, args: ['run', configFile, '--mutate', plan.files.join(',')], cwd });
    if (code !== 0) return code;
  }

  return 0;
}

export function main(env: Readonly<Record<string, string | undefined>>, repoRoot: string, run: CommandRunner = defaultRunner): number {
  const plans = planMutationRuns(env.MUTATION_FILES, repoRoot);
  return runMutationPlans(plans, repoRoot, run);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const code = main(process.env, repoRoot);
  if (code !== 0) process.exit(code);
}
