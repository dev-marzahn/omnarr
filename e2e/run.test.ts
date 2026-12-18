import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vite-plus/test';

import { listScenarioFiles, listScenarios, parseCliArgs, SCENARIO_KINDS, SCENARIOS, validateScenarios } from './run.ts';

const e2eDir = dirname(fileURLToPath(import.meta.url));
const runScript = join(e2eDir, 'run.ts');

describe('SCENARIOS registry', () => {
  test('every e2e/*.e2e.ts scenario declares a valid kind and feature, and no entry points to a missing file', () => {
    expect(validateScenarios(SCENARIOS, listScenarioFiles(e2eDir))).toEqual([]);
  });

  test('every scenario that imports playwright or viewer.ts is marked ui or screenshot', () => {
    for (const [name, spec] of Object.entries(SCENARIOS)) {
      const source = readFileSync(join(e2eDir, spec.file), 'utf8');
      const usesBrowser = /from\s+['"](?:playwright|\.\/viewer\.ts)['"]/.test(source);
      if (usesBrowser) {
        expect(['ui', 'screenshot'], `scenario "${name}" uses Playwright and must have kind "ui" or "screenshot"`).toContain(spec.kind);
      }
    }
  });

  test('no scenario feature is named after a release', () => {
    for (const [name, spec] of Object.entries(SCENARIOS)) {
      expect(spec.feature, `scenario "${name}" feature looks like a release`).not.toMatch(/^v?\d+\.\d+/);
    }
  });
});

describe('validateScenarios', () => {
  test('fails an unregistered scenario file with a message saying what to add', () => {
    const errors = validateScenarios({ install: { file: 'install.e2e.ts', kind: 'e2e', feature: 'install' } }, ['install.e2e.ts', 'brandNew.e2e.ts']);
    expect(errors).toEqual([
      `e2e/brandNew.e2e.ts is not registered in e2e/run.ts: add it to SCENARIOS with its kind (${SCENARIO_KINDS.join(' | ')}) and feature.`,
    ]);
  });

  test('fails a scenario pointing to a missing file', () => {
    const errors = validateScenarios({ ghost: { file: 'ghost.e2e.ts', kind: 'e2e', feature: 'install' } }, ['install.e2e.ts']);
    expect(errors).toEqual([
      'Scenario "ghost" in e2e/run.ts points to missing file "e2e/ghost.e2e.ts".',
      `e2e/install.e2e.ts is not registered in e2e/run.ts: add it to SCENARIOS with its kind (${SCENARIO_KINDS.join(' | ')}) and feature.`,
    ]);
  });

  test('fails a scenario with a blank feature, saying what to add', () => {
    const errors = validateScenarios(
      {
        emptyFeature: { file: 'a.e2e.ts', kind: 'e2e', feature: '' },
        blankFeature: { file: 'b.e2e.ts', kind: 'ui', feature: '   ' },
      },
      ['a.e2e.ts', 'b.e2e.ts'],
    );
    expect(errors).toEqual([
      'Scenario "emptyFeature" in e2e/run.ts declares no feature: add a feature name (not a release).',
      'Scenario "blankFeature" in e2e/run.ts declares no feature: add a feature name (not a release).',
    ]);
  });
});

describe('listScenarios and parseCliArgs', () => {
  const sample = {
    install: { file: 'install.e2e.ts', kind: 'e2e' as const, feature: 'install' },
    player: { file: 'player.e2e.ts', kind: 'ui' as const, feature: 'player' },
    shots: { file: 'shots.e2e.ts', kind: 'screenshot' as const, feature: 'library' },
  };

  test('lists all scenarios or only the requested kind', () => {
    expect(listScenarios(undefined, sample)).toEqual([
      { scenario: 'install', kind: 'e2e', feature: 'install' },
      { scenario: 'player', kind: 'ui', feature: 'player' },
      { scenario: 'shots', kind: 'screenshot', feature: 'library' },
    ]);
    expect(listScenarios('ui', sample)).toEqual([{ scenario: 'player', kind: 'ui', feature: 'player' }]);
    expect(listScenarios('screenshot', sample)).toEqual([{ scenario: 'shots', kind: 'screenshot', feature: 'library' }]);
  });

  test('parses --list, --list --kind, --kind, positional names and rejects invalid combinations', () => {
    expect(parseCliArgs(['--list'], sample)).toEqual({ ok: true, mode: 'list', kind: undefined });
    expect(parseCliArgs(['--list', '--kind', 'ui'], sample)).toEqual({ ok: true, mode: 'list', kind: 'ui' });
    expect(parseCliArgs(['--kind', 'e2e'], sample)).toEqual({ ok: true, mode: 'run', scenarios: ['install'] });
    expect(parseCliArgs(['player'], sample)).toEqual({ ok: true, mode: 'run', scenarios: ['player'] });
    expect(parseCliArgs([], sample)).toEqual({ ok: true, mode: 'run', scenarios: ['install', 'player', 'shots'] });

    expect(parseCliArgs(['--kind', 'bogus'], sample)).toEqual({ ok: false, message: 'Unknown kind: bogus. Known: e2e, ui, screenshot.' });
    expect(parseCliArgs(['--list', 'install'], sample)).toEqual({ ok: false, message: '--list does not accept scenario names.' });
    expect(parseCliArgs(['--kind', 'e2e', 'install'], sample)).toEqual({ ok: false, message: 'Cannot combine --kind with scenario names.' });
    expect(parseCliArgs(['nope'], sample)).toEqual({ ok: false, message: 'Unknown scenario: nope. Known: install, player, shots.' });
  });
});

describe('CLI --list output', () => {
  test('node e2e/run.ts --list prints JSON entries and --list --kind filters them', () => {
    const all = JSON.parse(execFileSync(process.execPath, [runScript, '--list'], { encoding: 'utf8' })) as unknown[];
    expect(all).toEqual(listScenarios());

    const uiOnly = JSON.parse(execFileSync(process.execPath, [runScript, '--list', '--kind', 'ui'], { encoding: 'utf8' })) as unknown[];
    expect(uiOnly).toEqual(listScenarios('ui'));
    expect(uiOnly.length).toBeGreaterThan(0);

    const e2eOnly = JSON.parse(execFileSync(process.execPath, [runScript, '--list', '--kind', 'e2e'], { encoding: 'utf8' })) as unknown[];
    expect(e2eOnly).toEqual(listScenarios('e2e'));
    expect(e2eOnly.length).toBeGreaterThan(0);
  });
});
