import { fileURLToPath } from 'node:url';

import { junitFile, type ListedScenario, listScenarios } from './run.ts';

type NightlyJob = {
  name: string;
  run: string;
  'system-packages'?: string[];
  'timeout-minutes': number;
  junit?: string[];
  'failure-artifacts'?: string[];
};

const RUNS_ON_THE_NIGHTLYS_IMAGES = 'stackUpgrade';

const INSTALL_CHROMIUM = 'e2e/node_modules/.bin/playwright install --with-deps chromium';

const CHECK: NightlyJob = {
  name: 'Check',
  run: ['bun run ready --reporter=default --reporter=junit --outputFile.junit=reports/junit.xml', 'node scripts/check-ports.ts'].join('\n'),
  'system-packages': ['ffmpeg', 'unar'],
  'timeout-minutes': 20,
  junit: ['apps/*/reports/junit.xml', 'packages/*/reports/junit.xml', 'scripts/reports/junit.xml', 'e2e/reports/junit.xml'],
};

const WORKER_IMAGE_TESTS: NightlyJob = {
  name: 'Worker image and its tests',
  run: [
    'mkdir -m 777 worker-junit',
    'docker build -f apps/worker/Dockerfile --target test -t omnarr-worker-test .',
    'docker run --rm -v "$PWD/worker-junit:/reports" omnarr-worker-test /src/apps/worker/node_modules/.bin/vp test run --reporter=default --reporter=junit --outputFile.junit=/reports/junit.xml',
  ].join('\n'),
  'timeout-minutes': 20,
  junit: ['worker-junit/junit.xml'],
};

const DEPLOY_SMOKE_TEST: NightlyJob = {
  name: 'Deploy and worker handshake',
  run: 'bun run build\nbun run smoke',
  'timeout-minutes': 20,
};

function scenarioJob({ scenario, kind }: ListedScenario): NightlyJob {
  const run = `node e2e/run.ts ${scenario}`;
  return {
    name: `End-to-end (${scenario})`,
    run: kind === 'e2e' ? run : `${INSTALL_CHROMIUM}\n${run}`,
    'timeout-minutes': 45,
    junit: [`e2e/${junitFile(scenario)}`],
    'failure-artifacts': ['e2e/artifacts'],
  };
}

export function nightlyJobs(scenarios: readonly ListedScenario[]): NightlyJob[] {
  return [CHECK, WORKER_IMAGE_TESTS, DEPLOY_SMOKE_TEST, ...scenarios.filter(({ scenario }) => scenario !== RUNS_ON_THE_NIGHTLYS_IMAGES).map(scenarioJob)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(nightlyJobs(listScenarios())));
}
