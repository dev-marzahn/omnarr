// `imports.resolveFiles`: the Units each file of an
// import holds, by matchTitle on the candidate and resolveUnits, as
// search and RSS resolve a release. Works come from the real subscribe path
// with TMDB, XEM and Anime-Lists behind fakes; the import job is the one
// `steps.startImport` enqueues, claimed by the fake worker.
import { type LeasedJob } from '@omnarr/contracts';
import { emberRite, jojoParts, SERIES } from '@omnarr/e2e/fakes/tmdb/fixtures';
import { parseRelease } from '@omnarr/parser';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { fakeWorker } from './fakeWorker';
import missingSeasonXml from './fixtures/animeLists/missingSeason.xml?raw';
import jojoPartsNames from './fixtures/xem/jojoPartsNames.json';
import jojoPartsShape from './fixtures/xem/jojoPartsShape.json';
import missingSeasonShape from './fixtures/xem/missingSeasonShape.json';
import {
  asAdmin,
  fetchXem,
  seedAnimeLists,
  seedIndexer,
  seedLibraries,
  seedXemList,
  settleSearches,
  setup,
  useMetadataFakes,
  worker,
  type Backend,
  type Libraries,
} from './setup';

let t: Backend;
let admin: Awaited<ReturnType<typeof asAdmin>>;
let libraries: Libraries;

beforeEach(async () => {
  vi.useFakeTimers();
  t = setup();
  admin = await asAdmin(t, 30 * 86_400_000);
  libraries = await seedLibraries(t);
  useMetadataFakes();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function subscribe(tmdbId: string, seasons: number[], kind: 'series' | 'movie' = 'series'): Promise<Id<'works'>> {
  const { workId } = await admin.action(api.api.library.subscribe, {
    tmdbId,
    kind,
    libraryId: kind === 'series' ? libraries.series : libraries.movies,
    releaseProfileId: libraries.releaseProfileId,
    seasons,
  });
  await settleSearches(t);
  return workId;
}

const unitAt = async (workId: Id<'works'>, season: number, episode: number): Promise<Id<'units'>> =>
  (await t.run((ctx) =>
    ctx.db
      .query('units')
      .withIndex('by_work_tmdb', (q) => q.eq('workId', workId).eq('tmdbSeason', season).eq('tmdbEpisode', episode))
      .unique(),
  ))!._id;

/**
 * A Grab of `title` for `unitIds` (and a pack's other Units) whose download
 * finished at `contentPath`, and its import job as the worker leases it.
 */
async function leasedImport(
  workId: Id<'works'>,
  title: string,
  unitIds: Id<'units'>[],
  options: { alsoContainsUnitIds?: Id<'units'>[]; contentPath?: string } = {},
): Promise<LeasedJob> {
  const indexerId = await seedIndexer(t);
  const grabId = await t.run(async (ctx) => {
    const work = (await ctx.db.get(workId))!;
    const searchAttemptId = await ctx.db.insert('searchAttempts', {
      unitIds,
      wantedUnitIds: unitIds,
      workId,
      groupKind: 'episode',
      trigger: 'manual',
      state: 'picked',
      indexerResults: [],
    });
    const candidateId = await ctx.db.insert('candidates', {
      searchAttemptId,
      indexerId,
      guid: title,
      title,
      downloadUrl: 'https://indexer.fake/get',
      sizeBytes: 1_000_000_000,
      protocol: 'usenet',
      publishedAt: 0,
      parsed: parseRelease(title, work.kind),
      unitIds,
      alsoContainsUnitIds: options.alsoContainsUnitIds ?? [],
      quality: 'webdl-1080p',
      qualityRank: 1,
      qualityAssumed: false,
      baseScore: 0,
      score: 0,
      scoreBreakdown: [],
      preparationStep: 'remux',
      preparationAssumed: false,
      outcome: 'picked',
    });
    const grabId = await ctx.db.insert('grabs', { candidateId, protocol: 'usenet', state: 'importing', cancelRequested: false });
    for (const unitId of unitIds) await ctx.db.insert('grabUnits', { grabId, unitId, outcome: 'pending' });
    await ctx.db.insert('downloads', {
      grabId,
      clientKind: 'nzbget',
      correlationTag: grabId,
      state: 'completed',
      clientStage: 'downloading',
      contentPath: options.contentPath ?? `/data/downloads/usenet/series/${title}`,
    });
    return grabId;
  });
  await t.mutation(internal.pipeline.steps.startImport, { grabId });
  const w = await fakeWorker(t);
  const [job] = await w.claim('import');
  return job!;
}

const resolveFiles = (job: LeasedJob, relPaths: string[]) =>
  t.query(api.jobs.imports.resolveFiles, {
    ...worker,
    jobId: job.jobId,
    leaseEpoch: job.leaseEpoch,
    files: relPaths.map((relPath) => ({ relPath, sizeBytes: 1_000_000_000 })),
  });

describe('resolveFiles', () => {
  test('a scene-numbered file resolves through its scene row to the TMDB Unit the Grab wanted', async () => {
    // Ember Rite: XEM's scene S03E01 is TMDB S01E08 (TMDB merged the show into one season).
    await seedAnimeLists(t, 'fixture-v1', missingSeasonXml);
    await seedXemList(t, [7700007]);
    useMetadataFakes({ series: [...SERIES, emberRite()], xem: { shows: { 7700007: { all: missingSeasonShape } } } });
    const workId = await subscribe('900007', [1]);
    const e8 = await unitAt(workId, 1, 8);
    const job = await leasedImport(workId, 'Ember.Rite.S03E01.720p.HDTV.x264-GRP', [e8]);

    expect(await resolveFiles(job, ['Ember.Rite.S03E01.720p.HDTV.x264-GRP.mkv'])).toEqual([
      { relPath: 'Ember.Rite.S03E01.720p.HDTV.x264-GRP.mkv', unitIds: [e8] },
    ]);
  });

  test('an absolute-numbered anime file resolves to the TMDB Unit', async () => {
    await seedAnimeLists(t);
    const workId = await subscribe('900002', [1, 2]);
    const s2e1 = await unitAt(workId, 2, 1);
    const job = await leasedImport(workId, '[Group] Star Lantern - 13 [1080p]', [s2e1]);

    expect(await resolveFiles(job, ['[Group] Star Lantern - 13 [1080p].mkv'])).toEqual([{ relPath: '[Group] Star Lantern - 13 [1080p].mkv', unitIds: [s2e1] }]);
  });

  test("the alias the candidate's title matched is passed: a second-season name resolves through its AniDB entry", async () => {
    await seedAnimeLists(t);
    const workId = await subscribe('900002', [1, 2]);
    const s2e1 = await unitAt(workId, 2, 1);
    const job = await leasedImport(workId, '[Group] Star Lantern 2nd Season - 01 [1080p]', [s2e1]);

    expect(await resolveFiles(job, ['[Group] Star Lantern 2nd Season - 01 [1080p].mkv'])).toEqual([
      { relPath: '[Group] Star Lantern 2nd Season - 01 [1080p].mkv', unitIds: [s2e1] },
    ]);
  });

  test("the matched alias's scene season is passed: a Stone Ocean `- 01` file imports as S5E1, not unitNotFound", async () => {
    await seedXemList(t, [7700009]);
    useMetadataFakes({ series: [...SERIES, jojoParts()], xem: { shows: { 7700009: { all: jojoPartsShape, names: jojoPartsNames } } } });
    await fetchXem(t);
    const { workId } = await admin.action(api.api.library.subscribe, {
      tmdbId: '900009',
      kind: 'series',
      libraryId: libraries.series,
      releaseProfileId: libraries.releaseProfileId,
      seasons: [5],
      numberingScheme: 'anime',
    });
    await settleSearches(t);
    const s5e1 = await unitAt(workId, 5, 1);
    const job = await leasedImport(workId, '[SubsPlease] JoJos Bizarre Adventure - Stone Ocean - 01 (1080p)', [s5e1]);

    expect(await resolveFiles(job, ['[SubsPlease] JoJos Bizarre Adventure - Stone Ocean - 01 (1080p) [ABCD1234].mkv'])).toEqual([
      { relPath: '[SubsPlease] JoJos Bizarre Adventure - Stone Ocean - 01 (1080p) [ABCD1234].mkv', unitIds: [s5e1] },
    ]);
  });

  test('when matchTitle fails on the candidate, no alias is passed: the same file reads as absolute 1', async () => {
    await seedAnimeLists(t);
    const workId = await subscribe('900002', [1, 2]);
    const s2e1 = await unitAt(workId, 2, 1);
    const job = await leasedImport(workId, '[Group] Lantern of Stars - 01 [1080p]', [s2e1]);

    expect(await resolveFiles(job, ['[Group] Star Lantern 2nd Season - 01 [1080p].mkv'])).toEqual([
      { relPath: '[Group] Star Lantern 2nd Season - 01 [1080p].mkv', unitIds: [await unitAt(workId, 1, 1)] },
    ]);
  });

  describe('Harbour Lights (TMDB numbers)', () => {
    let workId: Id<'works'>;
    beforeEach(async () => {
      workId = await subscribe('900001', [1]);
    });

    test("a file of a pack's other Unit (alsoContains) returns that Unit: the worker skips it", async () => {
      const [e1, e2] = [await unitAt(workId, 1, 1), await unitAt(workId, 1, 2)];
      const job = await leasedImport(workId, 'Harbour.Lights.S01.1080p.WEB-DL.AAC2.0.H.264-GRPB', [e1], { alsoContainsUnitIds: [e2] });

      expect(
        await resolveFiles(job, ['Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv', 'Harbour.Lights.S01E02.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv']),
      ).toEqual([
        { relPath: 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv', unitIds: [e1] },
        { relPath: 'Harbour.Lights.S01E02.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv', unitIds: [e2] },
      ]);
    });

    test("a proper's revision comes back, so the worker can keep the higher of two files for one Unit", async () => {
      const e1 = await unitAt(workId, 1, 1);
      const job = await leasedImport(workId, 'Harbour.Lights.S01.1080p.WEB-DL.AAC2.0.H.264-GRPB', [e1]);

      expect(
        await resolveFiles(job, [
          'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv',
          'Harbour.Lights.S01E01.PROPER.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv',
        ]),
      ).toEqual([
        { relPath: 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv', unitIds: [e1] },
        { relPath: 'Harbour.Lights.S01E01.PROPER.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv', unitIds: [e1], revision: { version: 2, real: 0 } },
      ]);
    });

    test('a multi-episode file returns both Units, in order', async () => {
      const [e1, e2] = [await unitAt(workId, 1, 1), await unitAt(workId, 1, 2)];
      const job = await leasedImport(workId, 'Harbour.Lights.S01E01E02.1080p.WEB-DL.AAC2.0.H.264-GRPB', [e1, e2]);

      expect(await resolveFiles(job, ['Harbour.Lights.S01E01E02.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv'])).toEqual([
        { relPath: 'Harbour.Lights.S01E01E02.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv', unitIds: [e1, e2] },
      ]);
    });

    test('an obfuscated name with no numbers in its folders either returns no Units (noNumbers)', async () => {
      const e1 = await unitAt(workId, 1, 1);
      const job = await leasedImport(workId, 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB', [e1], {
        contentPath: '/data/downloads/usenet/series/tigTH0xa4dVeMHQ',
      });

      // A season folder names no episode, so it is no fallback either.
      expect(await resolveFiles(job, ['tigTH0xa4dVeMHQ55EenTdeSvgRmA5Ek.mkv', 'Season 01/abc.mkv'])).toEqual([
        { relPath: 'tigTH0xa4dVeMHQ55EenTdeSvgRmA5Ek.mkv', unitIds: [], problem: 'noNumbers' },
        { relPath: 'Season 01/abc.mkv', unitIds: [], problem: 'noNumbers' },
      ]);
    });

    test("a file name without numbers falls back to its folder's name, the download's own folder for a file at its root", async () => {
      const [e1, e3] = [await unitAt(workId, 1, 1), await unitAt(workId, 1, 3)];
      const job = await leasedImport(workId, 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB', [e1], {
        contentPath: '/data/downloads/usenet/series/Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB',
      });

      expect(await resolveFiles(job, ['tigTH0xa4dVeMHQ55EenTdeSvgRmA5Ek.mkv', 'Harbour.Lights.S01E03.1080p.WEB-DL-GRP/abc.mkv'])).toEqual([
        { relPath: 'tigTH0xa4dVeMHQ55EenTdeSvgRmA5Ek.mkv', unitIds: [e1] },
        { relPath: 'Harbour.Lights.S01E03.1080p.WEB-DL-GRP/abc.mkv', unitIds: [e3] },
      ]);
    });

    test('numbers no Unit has return no Units (unitNotFound)', async () => {
      const e1 = await unitAt(workId, 1, 1);
      const job = await leasedImport(workId, 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB', [e1]);

      expect(await resolveFiles(job, ['Harbour.Lights.S01E09.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv'])).toEqual([
        { relPath: 'Harbour.Lights.S01E09.1080p.WEB-DL.AAC2.0.H.264-GRPB.mkv', unitIds: [], problem: 'unitNotFound' },
      ]);
    });

    test('a stale leaseEpoch is refused', async () => {
      const job = await leasedImport(workId, 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB', [await unitAt(workId, 1, 1)]);
      await expect(resolveFiles({ ...job, leaseEpoch: job.leaseEpoch + 1 }, ['a.mkv'])).rejects.toThrow(/staleLease/);
    });

    test('an admin caller is refused: the worker token is the only way in', async () => {
      const job = await leasedImport(workId, 'Harbour.Lights.S01E01.1080p.WEB-DL.AAC2.0.H.264-GRPB', [await unitAt(workId, 1, 1)]);
      await expect(
        admin.query(api.jobs.imports.resolveFiles, { ...worker, workerToken: 'session-token', jobId: job.jobId, leaseEpoch: job.leaseEpoch, files: [] }),
      ).rejects.toThrow(/unauthorized/);
    });
  });

  test('a movie has no numbers to resolve: the worker never asks, and each file comes back without Units', async () => {
    const workId = await subscribe('900101', [], 'movie');
    const unitId = (await t.run((ctx) =>
      ctx.db
        .query('units')
        .withIndex('by_work', (q) => q.eq('workId', workId))
        .first(),
    ))!._id;
    const job = await leasedImport(workId, 'Lighthouse.Keeper.2020.1080p.WEB-DL.AAC2.0.H.264-GRP', [unitId]);

    expect(await resolveFiles(job, ['Lighthouse.Keeper.2020.1080p.WEB-DL.AAC2.0.H.264-GRP.mkv'])).toEqual([
      { relPath: 'Lighthouse.Keeper.2020.1080p.WEB-DL.AAC2.0.H.264-GRP.mkv', unitIds: [] },
    ]);
  });
});
