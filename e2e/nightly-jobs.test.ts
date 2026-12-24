import { expect, test } from 'vite-plus/test';

import { nightlyJobs } from './nightly-jobs.ts';
import { listScenarios, SCENARIOS } from './run.ts';

const runs = (scenarios: Parameters<typeof nightlyJobs>[0]) => nightlyJobs(scenarios).map((job) => job.run);

test('a new scenario runs in the nightly, with Chromium when it needs a browser', () => {
  const jobs = runs([
    { scenario: 'brandNew', kind: 'e2e', feature: 'library' },
    { scenario: 'brandNewPage', kind: 'ui', feature: 'library' },
  ]);
  expect(jobs).toContain('node e2e/run.ts brandNew');
  expect(jobs).toContainEqual(expect.stringMatching(/playwright install .*chromium\nnode e2e\/run\.ts brandNewPage$/));
});

test('only the upgrade is left to the job that has the published images', () => {
  const scenarioRuns = runs(listScenarios()).flatMap((run) => /node e2e\/run\.ts (\S+)$/.exec(run)?.[1] ?? []);
  expect(Object.keys(SCENARIOS).filter((scenario) => !scenarioRuns.includes(scenario))).toEqual(['stackUpgrade']);
});
