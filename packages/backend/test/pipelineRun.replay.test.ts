// Every hand-built history of `pipelineRun` replays on the current code,
// with its migrations.
import { expectReplays, migrate } from '@dev-marzahn/convex-workflow-migrations/replay';
import { describe, expect, test } from 'vite-plus/test';

import { pipelineRun } from '../convex/pipeline/workflow';
import { RELEASE_1, RELEASE_2 } from './histories/pipelineRun';

describe('pipelineRun replays', () => {
  test.each(Object.entries(RELEASE_1))('release 1, %s', async (_name, recorded) => {
    await expectReplays(pipelineRun, [recorded]);
  });

  test.each(Object.entries(RELEASE_2))('release 2, %s', async (_name, recorded) => {
    await expectReplays(pipelineRun, [recorded]);
  });

  test('a release 1 run waiting on a publish job drops the publish steps so finish runs next', () => {
    for (const recorded of [RELEASE_1.awaitingPublish!, RELEASE_1.publishCancelled!]) {
      const migrated = migrate(pipelineRun, recorded);
      expect(migrated.steps.map((step) => step.name)).toEqual([
        'pipeline/steps:submitDownload',
        'job:job1',
        'download:dl1',
        'pipeline/steps:startImport',
        'job:job2',
      ]);
    }
  });
});
