import type { WorkDetails } from '@omnarr/contracts';
import { beforeEach, describe, expect, test } from 'vite-plus/test';

import { api, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { metadataProvider } from '../convex/metadata/provider';
import { titleDetails } from '../convex/player/details';
import { pipelineHarness } from './harness';
import { settleSearches, TMDB_API_KEY, useFetchFakes } from './setup';

const h = pipelineHarness();
let requests: URL[];

const SHARED_PHOTO = '/person-7001.jpg';

beforeEach(() => {
  requests = useFetchFakes();
});

const lookup = (tmdbId: string, kind: 'series' | 'movie', language = 'en-US') => metadataProvider(TMDB_API_KEY, language).lookupWork(tmdbId, kind);

const apiPaths = () => requests.filter((url) => url.pathname.startsWith('/3/')).map((url) => url.pathname);

describe('the TMDB sync reads the details', () => {
  test('a series: genres, the episodes’ usual runtime, the creator, and the top-billed 10 in billing order with their main role', async () => {
    const work = await lookup('900001', 'series');
    expect(work!.details).toMatchObject({ genres: ['Drama'], runtimeMin: 45, crew: [{ job: 'creator', name: 'Ivo Brennan' }] });
    expect(work!.details.cast).toHaveLength(10);
    expect(work!.details.cast[0]).toEqual({ name: 'Mara Quill', character: 'Edith Marsh', profilePath: SHARED_PHOTO });
    expect(work!.details.cast.map((member) => member.name).slice(1, 3)).toEqual(['Tom Hale', 'Nell Ashby']);
    expect(work!.details.cast.map((member) => member.name)).not.toContain('Iris Fenn');
  });

  test('a series costs no request beyond its details and seasons', async () => {
    await lookup('900001', 'series');
    expect(apiPaths()).toEqual(['/3/tv/900001', '/3/tv/900001/season/0', '/3/tv/900001/season/1', '/3/tv/900001/season/2']);
    expect(requests[0]!.searchParams.get('append_to_response')).toContain('aggregate_credits,content_ratings');
  });

  test('a movie: the director only, its runtime, its theatrical rating, and a cast member TMDB has no character or photo for has none', async () => {
    const work = await lookup('900101', 'movie', 'en-GB');
    expect(apiPaths()).toEqual(['/3/movie/900101']);
    expect(work!.details).toEqual({
      genres: ['Drama'],
      runtimeMin: 104,
      certification: { country: 'GB', rating: '12A' },
      cast: [{ name: 'June Harrow', character: 'Clara', profilePath: '/person-7201.jpg' }, { name: 'Pia Stone' }],
      crew: [{ job: 'director', name: 'Wren Adair' }],
    });
  });

  test("the certification is the metadata language's region's, else the US one, else none", async () => {
    expect((await lookup('900001', 'series', 'en-GB'))!.details.certification).toEqual({ country: 'GB', rating: '15' });
    expect((await lookup('900001', 'series', 'de-DE'))!.details.certification).toEqual({ country: 'US', rating: 'TV-14' });
    expect((await lookup('900001', 'series', 'fr'))!.details.certification).toEqual({ country: 'US', rating: 'TV-14' });
    expect((await lookup('900101', 'movie', 'en-US'))!.details.certification).toBeUndefined();
    expect((await lookup('900002', 'series', 'en-GB'))!.details.certification).toBeUndefined();
  });

  test('a title TMDB lists no credits for has empty lists and no crew', async () => {
    const work = await lookup('900008', 'series');
    expect(work!.details).toEqual({ genres: ['Comedy'], runtimeMin: 45, cast: [], crew: [] });
  });
});

describe('titleDetails', () => {
  let workId: Id<'works'>;
  beforeEach(async () => {
    workId = await h.subscribe([1]);
  });

  const details = () => h.t.run((ctx) => titleDetails(ctx, workId));

  test('serves the stored details with each photo as a storage URL, never a TMDB address', async () => {
    const shown = await details();
    expect(shown.cast).toHaveLength(10);
    expect(shown.cast.every((member) => /^https?:\/\//.test(member.photoUrl ?? ''))).toBe(true);
    expect(shown.cast[0]).toMatchObject({ name: 'Mara Quill', character: 'Edith Marsh' });
    expect(JSON.stringify(shown)).not.toMatch(/tmdb|\/t\/p\/|profilePath/i);
    expect(requests.filter((url) => url.pathname.startsWith('/t/p/w185/'))).toHaveLength(10);
  });

  const storeDetails = (stored: WorkDetails | undefined) =>
    h.t.run(async (ctx) => {
      const meta = await ctx.db
        .query('workMetadata')
        .withIndex('by_work', (q) => q.eq('workId', workId))
        .unique();
      await ctx.db.patch(meta!._id, { details: stored });
    });

  test("shows TMDB's first three genres", async () => {
    await storeDetails({ genres: ['Drama', 'Mystery', 'Crime', 'Comedy'], cast: [], crew: [] });
    expect((await details()).genres).toEqual(['Drama', 'Mystery', 'Crime']);
  });

  test('a Work synced before the details has empty ones until its next sync fills them', async () => {
    await storeDetails(undefined);
    expect(await details()).toEqual({ genres: [], cast: [], crew: [] });
    await h.t.action(internal.metadata.sync.syncWork, { workId });
    await settleSearches(h.t);
    expect((await details()).cast[0]!.photoUrl).toMatch(/^https?:\/\//);
  });
});

describe('person photos', () => {
  const subscribeNorthbound = async () => {
    const { workId } = await h.admin.action(api.api.library.subscribe, {
      tmdbId: '900003',
      kind: 'series',
      libraryId: h.libraries.series,
      releaseProfileId: h.libraries.releaseProfileId,
      seasons: [1],
    });
    await settleSearches(h.t);
    return workId;
  };
  const sharedRows = async () => (await h.all('images')).filter((row) => row.path === SHARED_PHOTO);
  const sharedFetches = () => requests.filter((url) => url.pathname === `/t/p/w185${SHARED_PHOTO}`).length;

  test('a photo two Works use is fetched and stored once', async () => {
    await h.subscribe([1]);
    await subscribeNorthbound();
    const rows = await sharedRows();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.storageId)).size).toBe(1);
    expect(sharedFetches()).toBe(1);
  });

  test("a Work's deletion drops the photos only it used and keeps the shared one", async () => {
    const harbour = await h.subscribe([1]);
    await subscribeNorthbound();
    const harbourOnly = (await h.all('images')).find((row) => row.workId === harbour && row.path === '/person-7002.jpg')!;
    const [shared] = await sharedRows();
    await h.admin.mutation(api.api.library.deleteWork, { workId: harbour, deleteFiles: false });
    await settleSearches(h.t);
    expect(await h.t.run((ctx) => ctx.storage.getUrl(harbourOnly.storageId))).toBeNull();
    expect(await sharedRows()).toHaveLength(1);
    expect(await h.t.run((ctx) => ctx.storage.getUrl(shared!.storageId))).not.toBeNull();
  });

  test('a photo whose shared copy went away between the plan and the share is handed back to be fetched', async () => {
    const harbour = await h.subscribe([1]);
    const gone = { path: '/person-gone.jpg', size: 'w185' };
    const unshared = await h.t.mutation(internal.metadata.images.share, { workId: harbour, images: [gone] });
    expect(unshared).toEqual([gone]);
    expect((await h.all('images')).filter((row) => row.path === gone.path)).toEqual([]);
  });

  test('a stale shared photo is fetched again once, and every Work using it moves to the new file', async () => {
    await h.subscribe([1]);
    const northbound = await subscribeNorthbound();
    const [old] = await sharedRows();
    await h.t.run(async (ctx) => {
      for (const row of await ctx.db.query('images').collect()) if (row.path === SHARED_PHOTO) await ctx.db.patch(row._id, { fetchedAt: 0 });
    });
    await h.t.action(internal.metadata.images.fetchForWork, { workId: northbound });
    const rows = await sharedRows();
    expect(new Set(rows.map((row) => row.storageId))).toEqual(new Set([rows[0]!.storageId]));
    expect(rows[0]!.storageId).not.toBe(old!.storageId);
    expect(sharedFetches()).toBe(2);
    expect(await h.t.run((ctx) => ctx.storage.getUrl(old!.storageId))).toBeNull();
  });
});
