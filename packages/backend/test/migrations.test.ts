// The data migrations in convex/migrations/, each run to completion on rows
// stored in the shape before it.
import { runToCompletion } from '@convex-dev/migrations';
import migrationsComponent from '@convex-dev/migrations/test';
import { type PlatformId, type TargetFormat, targetForDevices } from '@omnarr/contracts';
import { jojoParts, SERIES } from '@omnarr/e2e/fakes/tmdb/fixtures';
import { normalizeReleaseTitle } from '@omnarr/parser';
import { convexTest } from 'convex-test';
import { defineSchema } from 'convex/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, components, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { markersOf } from '../convex/library/markers';
import { findWorksByTitle, resolveUnits } from '../convex/metadata/resolve';
import { workForSearch } from '../convex/pipeline/search';
import { sameTarget } from '../convex/playback/profiles';
import schema from '../convex/schema';
import { seedFile, seedShow, seedUnit, settleUnitStates } from './fakePrepare';
import jojoPartsNames from './fixtures/xem/jojoPartsNames.json';
import jojoPartsShape from './fixtures/xem/jojoPartsShape.json';
import { asAdmin, drainPool, fetchXem, modules, seedLibraries, seedXemList, setup, useFetchFakes } from './setup';

test('0001: blocklist rows get the title key of the current rule, so a blocklisted spelling still blocks the other', async () => {
  const t = setup();
  migrationsComponent.register(t);
  const { series: libraryId, releaseProfileId } = await seedLibraries(t);
  await t.run(async (ctx) => {
    const workId = await ctx.db.insert('works', {
      libraryId,
      kind: 'series',
      title: 'Lantern Keeper',
      numberingScheme: 'anime',
      releaseProfileId,
      monitorNewUnits: true,
    });
    // The key the rule before 2026-11-17 stored for this title.
    await ctx.db.insert('blocklist', {
      workId,
      releaseKey: 'guid-1',
      normalizedTitle: '[subgroup] lantern keeper 1076 (1080p) [5a6b7c8d]',
      title: '[SubGroup] Lantern Keeper - 1076 (1080p) [5A6B7C8D]',
      reason: 'manual',
    });

    await runToCompletion(ctx, components.migrations, internal.migrations['0001_blocklist_release_title_key'].default);

    const [row] = await ctx.db.query('blocklist').collect();
    expect(row!.normalizedTitle).toBe('subgroup lantern keeper 1076 1080p');
    expect(row!.normalizedTitle).toBe(normalizeReleaseTitle('[SubGroup].Lantern.Keeper-1076.1080p'));
  });
});

test("0007: a stored alias's scene season becomes its part season, and the alias reads the same before and after", async () => {
  const t = setup();
  migrationsComponent.register(t);
  const { series: libraryId, releaseProfileId } = await seedLibraries(t);
  const workId = await t.run((ctx) =>
    ctx.db.insert('works', { libraryId, kind: 'series', title: 'Lantern Keeper', numberingScheme: 'anime', releaseProfileId, monitorNewUnits: true }),
  );
  const aliasId = await t.run((ctx) =>
    ctx.db.insert('workAliases', {
      workId,
      title: 'Lantern Keeper Part 2',
      normalized: 'lantern keeper part 2',
      compact: 'lanternkeeperpart2',
      source: 'xem',
      sceneSeason: 2,
    }),
  );
  const view = () => t.run(async (ctx) => (await workForSearch(ctx, (await ctx.db.get(workId))!)).aliases);
  const asRead = [{ aliasId, normalized: 'lantern keeper part 2', partSeason: { season: 2, ordering: 'scene' } }];
  expect(await view()).toEqual(asRead);

  await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0007_work_alias_part_season'].default));
  const row = await t.run((ctx) => ctx.db.get(aliasId));
  expect(row).toMatchObject({ partSeason: { season: 2, ordering: 'scene' } });
  expect(row).not.toHaveProperty('sceneSeason');
  expect(await view()).toEqual(asRead);
});

test('0002: aliases get their compact form, so findWorksByTitle finds them across a hyphen', async () => {
  // Rows from before 0002 have no `compact`; convex-release's first push runs migrations with validation off.
  const t = convexTest(defineSchema(schema.tables, { schemaValidation: false }), modules);
  migrationsComponent.register(t);
  await t.run(async (ctx) => {
    const workId = await ctx.db.insert('works', {} as never);
    const old = (title: string, normalized: string) => ctx.db.insert('workAliases', { workId, title, normalized, source: 'tmdb' } as never);
    await old('Mori-sama Keeps Watch', 'morisama keeps watch');
    await old('Hoshi no Chōchin', 'hoshi no chochin');
    // A row a sync wrote after 0002 keeps its value.
    await ctx.db.insert('workAliases', { workId, title: 'Star Lantern', normalized: 'star lantern', compact: 'starlantern', source: 'tmdb' });

    await runToCompletion(ctx, components.migrations, internal.migrations['0002_work_alias_compact'].default);

    expect((await ctx.db.query('workAliases').collect()).map((a) => [a.normalized, a.compact])).toEqual([
      ['morisama keeps watch', 'morisamakeepswatch'],
      ['hoshi no chochin', 'hoshinochochin'],
      ['star lantern', 'starlantern'],
    ]);
    expect((await findWorksByTitle(ctx, 'mori sama keeps watch', 'releaseTitle')).map((m) => m.workId)).toEqual([workId]);
    expect((await findWorksByTitle(ctx, 'hoshinochochin', 'releaseTitle')).map((m) => m.workId)).toEqual([workId]);
  });
});

describe('0003: Works with XEM aliases sync again, so the aliases get their scene seasons', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("the next tick syncs the Work, and its part's name reads the number in its scene season", async () => {
    const t = setup();
    migrationsComponent.register(t);
    const admin = await asAdmin(t);
    const { series: libraryId, releaseProfileId } = await seedLibraries(t);
    await seedXemList(t, [7700009]);
    useFetchFakes({ series: [...SERIES, jojoParts()], xem: { shows: { 7700009: { all: jojoPartsShape, names: jojoPartsNames } } } });
    await fetchXem(t);
    const subscribe = (tmdbId: string, numberingScheme: 'anime' | 'standard') =>
      admin.action(api.api.library.subscribe, { tmdbId, kind: 'series', libraryId, releaseProfileId, seasons: [], numberingScheme });
    const { workId } = await subscribe('900009', 'anime');
    const { workId: otherId } = await subscribe('900001', 'standard');
    const later = Date.now() + 30 * 86_400_000;
    // `Stone Ocean - 01` resolved through its alias, as matchTitle passes it: the TMDB seasons of the Units found.
    const stoneOcean = () =>
      t.run(async (ctx) => {
        const alias = (await ctx.db.query('workAliases').collect()).find((a) => a.normalized === 'jojos bizarre adventure stone ocean')!;
        const matched =
          alias.partSeason === undefined ? ({ kind: 'plain' } as const) : ({ kind: 'partSeason', ...alias.partSeason, releaseSeason: 1 } as const);
        const result = await resolveUnits(ctx, workId, [{ absolute: 1 }], undefined, matched);
        return Promise.all(result.unitIds.map(async (id) => (await ctx.db.get(id))!.tmdbSeason));
      });

    // The rows as a sync before the fix left them: XEM aliases without a scene season, the next sync a month away.
    await t.run(async (ctx) => {
      for (const alias of await ctx.db.query('workAliases').collect()) if (alias.source === 'xem') await ctx.db.patch(alias._id, { partSeason: undefined });
      for (const row of await ctx.db.query('workMetadata').collect()) await ctx.db.patch(row._id, { nextSyncAt: later });
    });
    expect(await stoneOcean()).toEqual([]);

    await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0003_work_alias_scene_season'].default));
    const nextSync = await t.run(async (ctx) => Object.fromEntries((await ctx.db.query('workMetadata').collect()).map((row) => [row.workId, row.nextSyncAt])));
    expect(nextSync[workId]).toBeLessThan(later);
    expect(nextSync[otherId]).toBe(later);

    // The hourly tick, a little later.
    vi.advanceTimersByTime(60_000);
    await t.mutation(internal.metadata.schedule.tick, {});
    await drainPool(t);
    expect(await stoneOcean()).toEqual([5]);
  });
});

test('0008: a Unit that already plays gets its first playable time from its oldest file version, earlier than one stamped since the deploy; one that never played gets none', async () => {
  const t = setup();
  migrationsComponent.register(t);
  const libraries = await seedLibraries(t);
  const workId = await seedShow(t, libraries);
  const playing = await seedUnit(t, workId, 1);
  const stampedSinceDeploy = await seedUnit(t, workId, 2);
  const waiting = await seedUnit(t, workId, 3);
  const first = await seedFile(t, { unitIds: [playing] });
  const second = await seedFile(t, { unitIds: [stampedSinceDeploy], path: '/data/library/series/Show/E2.mkv', inode: '2049:2' });
  await settleUnitStates(t);
  await t.run(async (ctx) => {
    await ctx.db.patch(playing, { firstPlayableAt: undefined });
    await ctx.db.patch(stampedSinceDeploy, { firstPlayableAt: Date.now() + 60_000 });
  });

  await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0008_unit_first_playable'].default));
  const createdAt = (versionId: Id<'fileVersions'>) => t.run(async (ctx) => (await ctx.db.get(versionId))!._creationTime);
  const firstPlayable = await t.run(async (ctx) => ({
    playing: (await ctx.db.get(playing))!.firstPlayableAt,
    stampedSinceDeploy: (await ctx.db.get(stampedSinceDeploy))!.firstPlayableAt,
    waiting: (await ctx.db.get(waiting))!.firstPlayableAt,
  }));
  expect(firstPlayable).toEqual({ playing: await createdAt(first.versionIds[0]!), stampedSinceDeploy: await createdAt(second.versionIds[0]!) });
});

test('0019: in a file stored before, the last episode gets the credits, and an earlier one left alone in its file does not', async () => {
  const t = setup();
  migrationsComponent.register(t);
  const workId = await seedShow(t, await seedLibraries(t));
  const [first, second, third, fourth] = [
    await seedUnit(t, workId, 1),
    await seedUnit(t, workId, 2),
    await seedUnit(t, workId, 3),
    await seedUnit(t, workId, 4),
  ];
  const { fileId: whole } = await seedFile(t, { unitIds: [first, second] });
  const { fileId: lostItsLast } = await seedFile(t, { unitIds: [third, fourth], path: '/data/library/series/Show/E3-E4.mkv', inode: '2049:3' });
  const [fifth, sixth, seventh] = [await seedUnit(t, workId, 5), await seedUnit(t, workId, 6), await seedUnit(t, workId, 7)];
  const { fileId: wholeOfThree } = await seedFile(t, {
    unitIds: [fifth, sixth, seventh],
    path: '/data/library/series/Show/E5-E7.mkv',
    inode: '2049:4',
  });
  const credits = { startSeconds: 940, endSeconds: 990, source: 'chapters' as const };
  await t.run(async (ctx) => {
    for (const fileId of [whole, lostItsLast, wholeOfThree]) await ctx.db.patch(fileId, { markers: { credits } });
    for (const link of await ctx.db.query('fileUnits').collect()) {
      if (link.unitId === fourth) await ctx.db.delete(link._id);
      else await ctx.db.patch(link._id, { partCount: undefined });
    }
  });

  await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0019_file_unit_part_count'].default));

  const markersIn = (fileId: Id<'files'>, unitId: Id<'units'>) => t.run(async (ctx) => markersOf(ctx, unitId, (await ctx.db.get(fileId))!));
  expect(await markersIn(whole, first)).toEqual({});
  expect(await markersIn(whole, second)).toEqual({ credits });
  expect(await markersIn(lostItsLast, third)).toEqual({});
  expect(await markersIn(wholeOfThree, fifth)).toEqual({});
  expect(await markersIn(wholeOfThree, sixth)).toEqual({});
  expect(await markersIn(wholeOfThree, seventh)).toEqual({ credits });
});

test('0009: every old combination of ticks maps to Platforms with an identical target, custom maps devices while keeping mode and target untouched, and a second run is a no-op', async () => {
  const t = convexTest(defineSchema(schema.tables, { schemaValidation: false }), modules);
  migrationsComponent.register(t);
  const oldTargets: Record<string, TargetFormat> = {
    chrome: {
      containers: ['mp4'],
      video: { codecs: ['h264', 'av1'], maxHeight: null, maxBitrateKbps: null, hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 10 } },
      audio: { codecs: ['aac', 'mp3', 'opus', 'flac'], maxChannels: 2 },
      subtitles: { mode: 'text', textFormats: ['srt', 'ass'] },
    },
    jellyfinAndroid: {
      containers: ['mp4'],
      video: { codecs: ['h264'], maxHeight: 1080, maxBitrateKbps: null, hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 8 } },
      audio: { codecs: ['aac', 'mp3', 'opus', 'flac'], maxChannels: 2 },
      subtitles: { mode: 'text', textFormats: ['srt', 'ass'] },
    },
    jellyfinFireTv: {
      containers: ['mp4', 'mkv'],
      video: { codecs: ['h264', 'hevc'], maxHeight: 2160, maxBitrateKbps: null, hdr: 'hdr10', maxBitDepth: { h264: 8, hevc: 10, av1: 8 } },
      audio: { codecs: ['aac', 'ac3', 'eac3', 'mp3', 'opus', 'flac'], maxChannels: 6 },
      subtitles: { mode: 'text', textFormats: ['srt'] },
    },
    'chrome+jellyfinAndroid': {
      containers: ['mp4'],
      video: { codecs: ['h264'], maxHeight: 1080, maxBitrateKbps: null, hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 8 } },
      audio: { codecs: ['aac', 'mp3', 'opus', 'flac'], maxChannels: 2 },
      subtitles: { mode: 'text', textFormats: ['srt', 'ass'] },
    },
    'chrome+jellyfinFireTv': {
      containers: ['mp4'],
      video: { codecs: ['h264'], maxHeight: 2160, maxBitrateKbps: null, hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 8 } },
      audio: { codecs: ['aac', 'mp3', 'opus', 'flac'], maxChannels: 2 },
      subtitles: { mode: 'text', textFormats: ['srt'] },
    },
    'jellyfinAndroid+jellyfinFireTv': {
      containers: ['mp4'],
      video: { codecs: ['h264'], maxHeight: 1080, maxBitrateKbps: null, hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 8 } },
      audio: { codecs: ['aac', 'mp3', 'opus', 'flac'], maxChannels: 2 },
      subtitles: { mode: 'text', textFormats: ['srt'] },
    },
    'chrome+jellyfinAndroid+jellyfinFireTv': {
      containers: ['mp4'],
      video: { codecs: ['h264'], maxHeight: 1080, maxBitrateKbps: null, hdr: 'sdrOnly', maxBitDepth: { h264: 8, hevc: 8, av1: 8 } },
      audio: { codecs: ['aac', 'mp3', 'opus', 'flac'], maxChannels: 2 },
      subtitles: { mode: 'text', textFormats: ['srt'] },
    },
  };
  const combinations: { old: string[]; expected: PlatformId[]; target: TargetFormat }[] = [
    { old: ['chrome'], expected: ['desktopBrowser'], target: oldTargets.chrome! },
    { old: ['jellyfinAndroid'], expected: ['androidPhone'], target: oldTargets.jellyfinAndroid! },
    { old: ['jellyfinFireTv'], expected: ['androidTv', 'fireTv'], target: oldTargets.jellyfinFireTv! },
    { old: ['chrome', 'jellyfinAndroid'], expected: ['desktopBrowser', 'androidPhone'], target: oldTargets['chrome+jellyfinAndroid']! },
    { old: ['chrome', 'jellyfinFireTv'], expected: ['desktopBrowser', 'androidTv', 'fireTv'], target: oldTargets['chrome+jellyfinFireTv']! },
    { old: ['jellyfinAndroid', 'jellyfinFireTv'], expected: ['androidPhone', 'androidTv', 'fireTv'], target: oldTargets['jellyfinAndroid+jellyfinFireTv']! },
    {
      old: ['chrome', 'jellyfinAndroid', 'jellyfinFireTv'],
      expected: ['desktopBrowser', 'androidPhone', 'androidTv', 'fireTv'],
      target: oldTargets['chrome+jellyfinAndroid+jellyfinFireTv']!,
    },
  ];
  const customTarget: TargetFormat = { ...oldTargets.jellyfinFireTv!, containers: ['mkv'] };
  const seeded = await t.run(async (ctx) => {
    const ids = await Promise.all(
      combinations.map(({ old, target }, index) =>
        ctx.db.insert('playbackProfiles', {
          name: `Old ${index}`,
          mode: 'devices',
          devices: old,
          target,
          deviceTableVersion: 1,
        } as never),
      ),
    );
    const customId = await ctx.db.insert('playbackProfiles', {
      name: 'Custom',
      mode: 'custom',
      devices: ['chrome', 'jellyfinAndroid'],
      target: customTarget,
      deviceTableVersion: 1,
    } as never);
    return { ids, customId };
  });
  const customBefore = await t.run((ctx) => ctx.db.get(seeded.customId));

  await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0009_platform_devices'].default));
  const afterFirst = await t.run(async (ctx) => ({
    profiles: await Promise.all(seeded.ids.map((id) => ctx.db.get(id))),
    custom: await ctx.db.get(seeded.customId),
    renditions: await ctx.db.query('renditions').collect(),
  }));

  for (const [index, entry] of combinations.entries()) {
    const row = afterFirst.profiles[index]!;
    expect(row.devices).toEqual(entry.expected);
    expect(row.devices).not.toContain('safari');
    expect(sameTarget(row.target, entry.target)).toBe(true);
    expect(JSON.stringify(targetForDevices(row.devices!, row.maxHeightOverride))).toBe(JSON.stringify(entry.target));
  }
  expect(afterFirst.custom).toMatchObject({ mode: 'custom', devices: ['desktopBrowser', 'androidPhone'], deviceTableVersion: 1 });
  expect(JSON.stringify(afterFirst.custom!.target)).toBe(JSON.stringify(customBefore!.target));
  expect(afterFirst.renditions).toEqual([]);

  await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0009_platform_devices'].default));
  const afterSecond = await t.run(async (ctx) => ({
    profiles: await Promise.all(seeded.ids.map((id) => ctx.db.get(id))),
    custom: await ctx.db.get(seeded.customId),
  }));
  expect(afterSecond).toEqual({ profiles: afterFirst.profiles, custom: afterFirst.custom });
});

test('0009: an unknown stored device id fails loudly instead of being dropped silently', async () => {
  const t = convexTest(defineSchema(schema.tables, { schemaValidation: false }), modules);
  migrationsComponent.register(t);
  const id = await t.run((ctx) =>
    ctx.db.insert('playbackProfiles', {
      name: 'Corrupt',
      mode: 'devices',
      devices: ['unknownClient'],
      deviceTableVersion: 1,
    } as never),
  );
  await expect(t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0009_platform_devices'].default))).rejects.toThrow(
    /Unknown stored platform id/,
  );
  expect((await t.run((ctx) => ctx.db.get(id)))?.devices).toEqual(['unknownClient']);
});
