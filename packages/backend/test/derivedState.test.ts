// `units.derivedState` from real entity rows: a season pack
// moves every Unit it covers, a Unit unmonitored mid-download is skipped,
// and the preparing and ready rules from rows written here.
import { beforeEach, describe, expect, test } from 'vite-plus/test';

import { api } from '../convex/_generated/api';
import { recomputeUnits } from '../convex/lib/derivedState';
import { WEBDL_PROBE } from './fakePrepare';
import type { FakeWorker } from './fakeWorker';
import { pipelineHarness, release } from './harness';

const h = pipelineHarness();
let w: FakeWorker;

const PACK = release('pack', 'Harbour.Lights.S01.1080p.WEB-DL.AAC2.0.H.264-GRPA', { sizeBytes: 9_000_000_000 });

const season1 = async () => (await h.all('units')).filter((unit) => unit.tmdbSeason === 1).sort((a, b) => a.tmdbEpisode! - b.tmdbEpisode!);
const states = async () => (await season1()).map((unit) => unit.derivedState);

beforeEach(async () => {
  await h.indexer([PACK]);
  await h.subscribe();
  w = await h.worker();
});

describe('a season pack', () => {
  test('moves every Unit it covers through the run, together', async () => {
    expect(await states()).toEqual(Array(6).fill('grabbed'));
    await w.submitAll();
    await h.settle();
    expect(await states()).toEqual(Array(6).fill('downloading'));
    await w.stage(await h.activeDownload(), 'postProcessing');
    expect(await states()).toEqual(Array(6).fill('repairUnpack'));
    await w.completed(await h.activeDownload());
    await h.settle();
    expect(await states()).toEqual(Array(6).fill('importing'));
    await w.importAll();
    await h.settle();
    expect(await states()).toEqual(Array(6).fill('preparing'));
    expect(await h.all('publications')).toHaveLength(0);
  });

  test('a Unit unmonitored mid-download stays in the Grab and is skipped at import', async () => {
    await w.submitAll();
    await h.settle();
    const [, e2] = await season1();
    await h.admin.mutation(api.api.units.setMonitored, { target: { kind: 'units', unitIds: [e2!._id] }, monitored: false });
    expect((await h.all('grabs'))[0]!.state).toBe('downloading');

    await w.completed(await h.activeDownload());
    await h.settle();
    const job = (await h.all('jobs')).find((row) => row.class === 'import')!;
    expect(job.payload?.class === 'import' && job.payload.expectedUnits.map((unit) => unit.episode)).toEqual([1, 3, 4, 5, 6]);
    await w.importAll();
    await h.settle();

    const outcomes = Object.fromEntries((await h.all('grabUnits')).map((row) => [row.unitId, row.outcome]));
    expect(outcomes[e2!._id]).toBe('skipped');
    expect(Object.values(outcomes).filter((outcome) => outcome === 'imported')).toHaveLength(5);
    expect(await states()).toEqual(['preparing', 'notMonitored', 'preparing', 'preparing', 'preparing', 'preparing']);
  });
});

describe('the preparing and ready rules, from rows', () => {
  async function fileFor(fits: boolean, pendingRendition = false, probed = true, kind: 'primary' | 'staged' = 'primary') {
    await h.admin.mutation(api.api.units.cancelGrab, { grabId: (await h.all('grabs'))[0]!._id });
    await h.settle();
    const [e1] = await season1();
    await h.t.run(async (ctx) => {
      const library = (await ctx.db.query('libraries').first())!;
      const fileId = await ctx.db.insert('files', {
        path: '/data/library/series/e1.mp4',
        sizeBytes: 1,
        inode: '1:1',
        ...(probed ? { probe: WEBDL_PROBE } : {}),
        origin: 'scan',
        role: 'source',
      });
      await ctx.db.insert('fileUnits', { fileId, unitId: e1!._id });
      await ctx.db.insert('fileVersions', {
        unitId: e1!._id,
        fileId,
        kind,
        playbackProfileId: library.playbackProfileId,
        fits,
      });
      const jobId = (await ctx.db.query('jobs').first())!._id;
      if (pendingRendition)
        await ctx.db.insert('renditions', {
          sourceFileId: fileId,
          jobId,
          playbackProfileId: library.playbackProfileId,
          steps: ['remux'],
          reason: 'import',
          state: 'pending',
        });
      await recomputeUnits(ctx, [e1!._id]);
    });
    return (await season1())[0]!.derivedState;
  }

  test('7: a fitting primary in place and probed is "ready"', async () => {
    expect(await fileFor(true)).toBe('ready');
    expect((await season1())[0]!.firstPlayableAt).toEqual(expect.any(Number));
  });

  test('6: a pending Rendition of its file is "preparing"', async () => {
    expect(await fileFor(false, true)).toBe('preparing');
  });

  test('a primary without a probe is not playable yet', async () => {
    expect(await fileFor(true, false, false)).toBe('wanted');
    expect((await season1())[0]!.firstPlayableAt).toBeUndefined();
  });

  test('a staged version is not playable', async () => {
    expect(await fileFor(true, false, true, 'staged')).toBe('wanted');
    expect((await season1())[0]!.firstPlayableAt).toBeUndefined();
  });

  test('a first file that is playable while its Rendition is pending is first playable now, though still "preparing"', async () => {
    expect(await fileFor(false, true)).toBe('preparing');
    expect((await season1())[0]!.firstPlayableAt).toEqual(expect.any(Number));
  });
});
