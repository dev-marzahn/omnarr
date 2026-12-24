import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PROJECT, releaseSlot, slotCount, takeSlot } from './host.ts';
import { buildImages, BUILT_MARKER } from './image.ts';
import { isScenarioKind, SCENARIO_KINDS, type ScenarioKind } from './kinds.ts';

export { isScenarioKind, SCENARIO_KINDS, type ScenarioKind };

const here = dirname(fileURLToPath(import.meta.url));

export type ScenarioSpec = {
  file: string;
  kind: ScenarioKind;
  feature: string;
};

export type ListedScenario = Omit<ScenarioSpec, 'file'> & {
  scenario: string;
};

export const SCENARIOS: Record<string, ScenarioSpec> = {
  compose: { file: 'compose.e2e.ts', kind: 'e2e', feature: 'install' },
  install: { file: 'install.e2e.ts', kind: 'e2e', feature: 'install' },
  pipeline: { file: 'pipeline.e2e.ts', kind: 'e2e', feature: 'pipeline' },
  torrents: { file: 'torrents.e2e.ts', kind: 'e2e', feature: 'torrents' },
  vpn: { file: 'vpn.e2e.ts', kind: 'e2e', feature: 'vpn' },
  upgrade: { file: 'upgrade.e2e.ts', kind: 'e2e', feature: 'upgrade' },
  scan: { file: 'scan.e2e.ts', kind: 'e2e', feature: 'scan' },
  stackUpgrade: { file: 'stackUpgrade.e2e.ts', kind: 'e2e', feature: 'upgrade' },
  nyaa: { file: 'nyaa.e2e.ts', kind: 'e2e', feature: 'indexers' },
  sites: { file: 'sites.e2e.ts', kind: 'e2e', feature: 'indexers' },
  player: { file: 'player.e2e.ts', kind: 'ui', feature: 'player' },
  ladder: { file: 'ladder.e2e.ts', kind: 'ui', feature: 'player' },
  skipIntro: { file: 'skipIntro.e2e.ts', kind: 'ui', feature: 'player' },
  offline: { file: 'offline.e2e.ts', kind: 'ui', feature: 'offline' },
  tv: { file: 'tv.e2e.ts', kind: 'ui', feature: 'tv' },
};

export function listScenarioFiles(dir: string = here): string[] {
  return readdirSync(dir)
    .filter((entry) => entry.endsWith('.e2e.ts'))
    .sort();
}

export function validateScenarios(scenarios: Record<string, ScenarioSpec>, scenarioFiles: readonly string[]): string[] {
  const errors: string[] = [];
  const fileSet = new Set(scenarioFiles);
  const registeredFiles = new Set<string>();

  for (const [name, spec] of Object.entries(scenarios)) {
    registeredFiles.add(spec.file);
    if (!fileSet.has(spec.file)) {
      errors.push(`Scenario "${name}" in e2e/run.ts points to missing file "e2e/${spec.file}".`);
    }
    if (spec.feature.trim().length === 0) {
      errors.push(`Scenario "${name}" in e2e/run.ts declares no feature: add a feature name (not a release).`);
    }
  }

  for (const file of scenarioFiles) {
    if (!registeredFiles.has(file)) {
      errors.push(`e2e/${file} is not registered in e2e/run.ts: add it to SCENARIOS with its kind (${SCENARIO_KINDS.join(' | ')}) and feature.`);
    }
  }

  return errors;
}

export function listScenarios(kind?: ScenarioKind, scenarios: Record<string, ScenarioSpec> = SCENARIOS): ListedScenario[] {
  return Object.entries(scenarios)
    .filter(([, spec]) => kind === undefined || spec.kind === kind)
    .map(([scenario, spec]) => ({ scenario, kind: spec.kind, feature: spec.feature }));
}

export const junitFile = (scenario: string): string => `artifacts/${scenario}.junit.xml`;

export type ParsedCli = { ok: true; mode: 'list'; kind?: ScenarioKind } | { ok: true; mode: 'run'; scenarios: string[] } | { ok: false; message: string };

export function parseCliArgs(argv: readonly string[], scenarios: Record<string, ScenarioSpec> = SCENARIOS): ParsedCli {
  let values: { list: boolean; kind?: string };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: {
        list: { type: 'boolean', default: false },
        kind: { type: 'string' },
      },
      allowPositionals: true,
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }

  let kind: ScenarioKind | undefined;
  if (values.kind !== undefined) {
    if (!isScenarioKind(values.kind)) {
      return { ok: false, message: `Unknown kind: ${values.kind}. Known: ${SCENARIO_KINDS.join(', ')}.` };
    }
    kind = values.kind;
  }

  if (values.list) {
    if (positionals.length > 0) {
      return { ok: false, message: '--list does not accept scenario names.' };
    }
    return { ok: true, mode: 'list', kind };
  }

  if (kind !== undefined) {
    if (positionals.length > 0) {
      return { ok: false, message: 'Cannot combine --kind with scenario names.' };
    }
    return { ok: true, mode: 'run', scenarios: listScenarios(kind, scenarios).map((entry) => entry.scenario) };
  }

  const unknown = positionals.filter((name) => !(name in scenarios));
  if (unknown.length > 0) {
    return { ok: false, message: `Unknown scenario: ${unknown.join(', ')}. Known: ${Object.keys(scenarios).join(', ')}.` };
  }

  return { ok: true, mode: 'run', scenarios: positionals.length > 0 ? positionals : Object.keys(scenarios) };
}

async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.message);
    return 2;
  }

  if (parsed.mode === 'list') {
    console.log(JSON.stringify(listScenarios(parsed.kind)));
    return 0;
  }

  if (parsed.scenarios.length === 0) {
    console.log('e2e: no matching scenarios');
    return 0;
  }

  const built = buildImages();
  console.log(`e2e: images ${BUILT_MARKER} (${built.toFixed(1)} s)`);
  console.log(`e2e: project ${PROJECT}, slot ${await takeSlot(PROJECT, slotCount())} of ${slotCount()}`);
  const env = { ...process.env, E2E_IMAGES_BUILT: BUILT_MARKER, E2E_SLOT_HELD: '1' };

  let failed = false;
  const times: string[] = [];
  for (const name of parsed.scenarios) {
    console.log(`e2e: ${name}`);
    const started = Date.now();
    const reporters = ['--reporter=verbose', '--reporter=junit', `--outputFile.junit=${junitFile(name)}`];
    const result = spawnSync(join(here, 'node_modules/.bin/vp'), ['test', '--config', 'vite.e2e.config.ts', ...reporters], {
      cwd: here,
      stdio: 'inherit',
      env: { ...env, E2E_SCENARIO: name, E2E_FILE: SCENARIOS[name]!.file },
    });
    if (result.status !== 0) failed = true;
    times.push(`${name} ${((Date.now() - started) / 1000).toFixed(0)} s${result.status === 0 ? '' : ' (failed)'}`);
  }
  console.log(`e2e: ${times.join(', ')}`);
  if (process.env.E2E_KEEP !== '1') releaseSlot(PROJECT);
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
