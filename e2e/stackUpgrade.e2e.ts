// An upgrade and a downgrade of the whole stack: the
// previous release's compose files and images with a library in them, then
// this build's, as a user replaces the files and runs `docker compose up -d`.
//
//   upgrade    a fixture build whose migration fails on purpose crash-loops
//              five times and leaves exactly one export, taken before its
//              first try; this build then reuses it, migrates and turns
//              healthy: the data survived, the worker connects, no secret
//              changed;
//   downgrade  the previous release comes back by restore: the export
//              imported into an emptied convex-data, and the library is as
//              it was;
//   /licenses  every project image carries its notices.
//
// The previous release is an older commit built here (releases.ts), or
// with E2E_FROM_VERSION the GitHub release of that version (release.yml).
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

import { makeFunctionReference } from 'convex/server';
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test';

import { failingBackend, fromRelease, type Release, toRelease } from './releases.ts';
import {
  accountClient,
  ADMIN,
  afterRestore,
  backups,
  compose,
  deploymentVariable,
  down,
  freePort,
  logs,
  NEWZNAB_KEY,
  ports,
  PROJECT,
  readGeneratedSecrets,
  releaseHasService,
  rows,
  secrets,
  setEnv,
  startWorker,
  up,
  useRelease,
  waitFor,
  type AccountClient,
  type Deployment,
} from './stack.ts';

// oxlint-disable-next-line typescript/no-explicit-any
type Any = any;
const query = (name: string, args: object = {}): Promise<Any> => d.admin.query(makeFunctionReference<'query'>(name), args);
const mutation = (name: string, args: object): Promise<Any> => d.admin.mutation(makeFunctionReference<'mutation'>(name), args);
const action = (name: string, args: object): Promise<Any> => d.admin.action(makeFunctionReference<'action'>(name), args);

let d: Deployment;
let from: Release;
let to: Release;
let failing: string;
let fromHasStream: boolean;
let fromHasJellyfin: boolean;
let workId: string;
let e1: string;
let e2: string;
/** The export the upgrade takes, and the downgrade restores. */
let exported: string;
/** The secrets the stack generated on the previous release. */
let before: Pick<typeof secrets, 'workerToken' | 'betterAuthSecret' | 'instanceSecret'>;
/** Each Grab's kind on the previous release, by id (null where it has none). */
let grabsBefore: Record<string, string | null>;
let profilesBefore: Record<string, { devices?: string[]; target?: unknown; deviceTableVersion?: number }>;

const UPGRADE_FROM_COMMIT = '2b7b5044';
const VIEWER_BOB = { username: 'upgrade_bob', password: `e2e-bob-${randomBytes(8).toString('hex')}` };
const JELLYFIN_ALICE = { username: 'jf_alice', password: `e2e-alice-${randomBytes(8).toString('hex')}` };
const RESUME_SECONDS = 1;
const TICKS_PER_SECOND = 10_000_000;

const grabKinds = () => Object.fromEntries(rows<{ _id: string; kind?: string }>(d.env, 'grabs').map((grab) => [grab._id, grab.kind ?? null]));
const playbackProfilesByName = () =>
  Object.fromEntries(
    rows<{ name: string; devices?: string[]; target?: unknown; deviceTableVersion?: number }>(d.env, 'playbackProfiles').map((profile) => [
      profile.name,
      { devices: profile.devices, target: profile.target, deviceTableVersion: profile.deviceTableVersion },
    ]),
  );
const unitEpisode = async (episode: number) =>
  (await query('api/library:detail', { workId })).units.find((row: Any) => row.tmdbSeason === 1 && row.tmdbEpisode === episode);
const unitE1 = () => unitEpisode(1);
const volume = (name: string) => `${PROJECT}_${name}`;
const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

const LEGACY_DEVICE_MIGRATION: Record<string, readonly string[]> = {
  chrome: ['desktopBrowser'],
  jellyfinAndroid: ['androidPhone', 'androidTv'],
  jellyfinFireTv: ['fireTv'],
};

const expectedDevicesAfterMigration = (devices: string[] | undefined): string[] =>
  Array.from(new Set((devices ?? []).flatMap((id) => LEGACY_DEVICE_MIGRATION[id] ?? [id])));

async function assertStreamPlays(client: AccountClient, unitId: string): Promise<void> {
  const { play } = (await client.mutation(makeFunctionReference<'mutation'>('api/player:play'), { unitId })) as Any;
  const [primary] = play.sources;
  const served = await fetch(`http://127.0.0.1:${ports.stream}${primary.url}`, { headers: { range: 'bytes=0-0' } });
  await served.body?.cancel();
  expect(served.status).toBe(206);
}

async function jellyfinPost(baseUrl: string, apiKey: string, path: string, body: object): Promise<Response> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `MediaBrowser Client="omnarr-e2e", Device="E2E", DeviceId="omnarr-e2e", Version="1.0.0", Token="${apiKey}"`,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Jellyfin POST ${path}: HTTP ${response.status} ${await response.text()}`);
  }
  return response;
}

async function seedJellyfinUserWatchState(baseUrl: string, apiKey: string, e1ItemId: string, e2ItemId: string): Promise<void> {
  const created = (await (await jellyfinPost(baseUrl, apiKey, '/Users/New', { Name: JELLYFIN_ALICE.username, Password: JELLYFIN_ALICE.password })).json()) as {
    Id: string;
  };
  await jellyfinPost(baseUrl, apiKey, `/UserItems/${e1ItemId}/UserData?userId=${created.Id}`, {
    PlaybackPositionTicks: RESUME_SECONDS * TICKS_PER_SECOND,
    Played: false,
    LastPlayedDate: '2026-06-01T12:00:00.0000000Z',
  });
  await jellyfinPost(baseUrl, apiKey, `/UserItems/${e2ItemId}/UserData?userId=${created.Id}`, {
    PlaybackPositionTicks: 0,
    Played: true,
    LastPlayedDate: '2026-06-02T12:00:00.0000000Z',
  });
}

async function expectViewerWatchState(client: AccountClient): Promise<void> {
  const first = (await client.query(makeFunctionReference<'query'>('api/player:unit'), { unitId: e1 })) as Any;
  const second = (await client.query(makeFunctionReference<'query'>('api/player:unit'), { unitId: e2 })) as Any;
  expect(first?.watch).toEqual({ watched: false, resumeSeconds: RESUME_SECONDS });
  expect(second?.watch).toEqual({ watched: true, resumeSeconds: null });
}

beforeAll(async () => {
  from = await fromRelease(UPGRADE_FROM_COMMIT);
  to = toRelease();
  failing = failingBackend(to);
  fromHasStream = releaseHasService(from.dir, 'stream');
  fromHasJellyfin = releaseHasService(from.dir, 'jellyfin');
  if (!process.env.E2E_FROM_VERSION) {
    expect(fromHasStream && fromHasJellyfin).toBe(true);
  }
  useRelease(from);
  const previousPort = await freePort();
  d = await up({ env: { OMNARR_JELLYFIN_PORT: String(previousPort) } });
  // A library on the previous release: an indexer, a subscription, and S01E01 downloaded, imported and in Jellyfin.
  await action('api/indexers:create', { name: 'Newznab Main', url: 'http://newznab:4120/api', apiKey: NEWZNAB_KEY, priority: 10 });
  const { library } = await query('api/library:list', { kind: 'series' });
  ({ workId } = await action('api/library:subscribe', {
    tmdbId: '900001',
    kind: 'series',
    libraryId: library.libraryId,
    releaseProfileId: library.defaultReleaseProfileId,
    seasons: [1],
  }));
  const { library: moviesLibrary } = await query('api/library:list', { kind: 'movies' });
  const moviesProfile = await query('api/playback:get', { libraryId: moviesLibrary.libraryId });
  await mutation('api/playback:update', {
    libraryId: moviesLibrary.libraryId,
    draft: {
      mode: 'devices',
      devices: moviesProfile.devicesAvailable.map((card: Any) => card.deviceId),
      keepOriginal: moviesProfile.keepOriginal,
      ...(moviesProfile.rungs === undefined ? {} : { rungs: moviesProfile.rungs }),
    },
  });
  startWorker('worker');
  if (fromHasJellyfin) {
    await waitFor(
      'the previous release setup to finish',
      async () => {
        const s = await query('api/jellyfin:status');
        return s.state === 'ready' ? s : undefined;
      },
      300_000,
      500,
    );
  }
  const readyE1 = await waitFor(
    'S01E01 to be ready on the previous release',
    async () => ((await unitEpisode(1))?.state === 'ready' ? await unitEpisode(1) : undefined),
    300_000,
  );
  const readyE2 = await waitFor(
    'S01E02 to be ready on the previous release',
    async () => ((await unitEpisode(2))?.state === 'ready' ? await unitEpisode(2) : undefined),
    300_000,
  );
  e1 = readyE1.unitId;
  e2 = readyE2.unitId;
  if (fromHasStream) {
    await action('api/viewers:create', VIEWER_BOB);
    const bob = accountClient(d, VIEWER_BOB.username);
    await bob.signIn(VIEWER_BOB.password);
    expect(await bob.mutation(makeFunctionReference<'mutation'>('api/player:savePosition'), { unitId: e1, seconds: RESUME_SECONDS })).toEqual({
      watched: false,
      resumeSeconds: RESUME_SECONDS,
    });
    expect(await bob.mutation(makeFunctionReference<'mutation'>('api/player:setWatched'), { unitId: e2, watched: true })).toEqual({
      watched: true,
      resumeSeconds: null,
    });
  }
  if (fromHasJellyfin) {
    const visibleItemRef = (unitId: string) =>
      waitFor(
        `Jellyfin publication for ${unitId}`,
        async () =>
          rows<{ unitId: string; state: string; targetItemRef?: string }>(d.env, 'publications').find((p) => p.unitId === unitId && p.state === 'visible')
            ?.targetItemRef,
        300_000,
        500,
      );
    const [e1ItemId, e2ItemId] = await Promise.all([visibleItemRef(e1), visibleItemRef(e2)]);
    const apiKey = rows<{ apiKey?: string }>(d.env, 'jellyfinServer')[0]?.apiKey;
    if (!apiKey) throw new Error('Jellyfin API key not found on previous release');
    await seedJellyfinUserWatchState(`http://127.0.0.1:${previousPort}`, apiKey, e1ItemId, e2ItemId);
  }
  before = { workerToken: secrets.workerToken, betterAuthSecret: secrets.betterAuthSecret, instanceSecret: secrets.instanceSecret };
  grabsBefore = grabKinds();
  profilesBefore = playbackProfilesByName();
  expect(Object.keys(grabsBefore)).not.toHaveLength(0);
}, 1_800_000);
afterAll(async () => {
  if (process.env.E2E_KEEP === '1') return;
  await down();
  execFileSync('docker', ['volume', 'rm', '-f', volume('convex-data-before-restore')], { stdio: 'ignore' });
});

describe('an upgrade with a migration', () => {
  test('a release whose migration fails crash-loops five times and leaves exactly one export, taken before its first try', async () => {
    expect(backups()).toEqual([]);
    useRelease({ dir: to.dir, images: { ...to.images, backend: failing } });
    compose(['up', '-d', 'backend']);
    const container = compose(['ps', '-a', '-q', 'backend']).trim();
    await waitFor('five restarts', async () => (Number(docker(['inspect', '-f', '{{.RestartCount}}', container])) >= 5 ? true : undefined), 600_000, 2_000);
    expect(logs('backend')).toContain('[convex-release] deploy failed');
    expect(logs('backend')).toContain('fails on purpose');
    const files = backups();
    expect(files).toEqual([expect.stringMatching(new RegExp(`^\\d{8}-\\d{6}-${from.version}-to-${to.version}\\.zip$`))]);
    exported = files[0]!;
    expect(deploymentVariable(d.env, 'CONVEX_RELEASE_VERSION')).toBe(from.version);
  });

  test('this release reuses that export, migrates and turns healthy, and the worker connects with the matching version', async () => {
    useRelease(to);
    compose(['up', '-d', '--wait', '--remove-orphans'], ['test', 'worker']);
    expect(backups()).toEqual([exported]);
    expect(deploymentVariable(d.env, 'CONVEX_RELEASE_VERSION')).toBe(to.version);
    // An apply that succeeded clears the recorded backup.
    expect(deploymentVariable(d.env, 'CONVEX_RELEASE_BACKUP')).toBe('');
    const status = await waitFor('the worker to connect', async () => {
      const s = await query('api/system:status');
      return s.worker?.connected && s.worker.accepted ? s : undefined;
    });
    expect(status.release.version).toBe(to.version);
    expect(status.banner).toBeUndefined();
  });

  test('this release starts the stream service, which serves a signed URL for the upgraded library', async () => {
    await assertStreamPlays(d.admin, e1);
  });

  test('the data survived, the migration ran, and no secret changed', async () => {
    expect(await unitE1()).toMatchObject({ unitId: e1, state: 'ready' });
    // 0004_grab_kind: every Grab from before upgrades is an initial one.
    expect(rows<{ kind?: string }>(d.env, 'grabs').map((grab) => grab.kind)).toEqual(expect.arrayContaining(['initial']));
    expect(rows<{ kind?: string }>(d.env, 'grabs').every((grab) => grab.kind !== undefined)).toBe(true);
    const profilesAfter = playbackProfilesByName();
    expect(profilesAfter.Series?.devices).toEqual(['desktopBrowser', 'androidPhone']);
    expect(profilesAfter.Movies?.devices).toEqual(expectedDevicesAfterMigration(profilesBefore.Movies?.devices));
    expect(profilesAfter.Series?.target).toEqual(profilesBefore.Series?.target);
    expect(profilesAfter.Movies?.target).toEqual(profilesBefore.Movies?.target);
    expect(rows<{ state: string }>(d.env, 'renditions').filter((r) => r.state === 'pending')).toEqual([]);
    expect(rows(d.env, 'jellyfinServer')).toEqual([]);
    expect(rows(d.env, 'playbackReports')).toEqual([]);
    if (fromHasJellyfin) {
      expect(docker(['volume', 'ls', '-q', '--filter', `name=${volume('jellyfin-config')}`])).toBe(volume('jellyfin-config'));
    }
    readGeneratedSecrets();
    expect({ workerToken: secrets.workerToken, betterAuthSecret: secrets.betterAuthSecret, instanceSecret: secrets.instanceSecret }).toEqual(before);
  });

  test('a Viewer from the previous release keeps their watch state and plays', async (ctx) => {
    ctx.skip(!fromHasStream);
    const bob = accountClient(d, VIEWER_BOB.username);
    await bob.signIn(VIEWER_BOB.password);
    await expectViewerWatchState(bob);
    await assertStreamPlays(bob, e1);
  });

  test('the watch-state import maps the Jellyfin user to a Viewer and brings their resume position and watched mark over', async (ctx) => {
    ctx.skip(!fromHasJellyfin);
    const created = (await action('api/viewers:create', JELLYFIN_ALICE)) as { viewer: { id: string } };
    const aliceViewerId = created.viewer.id;
    await mutation('api/watchImport:refresh', {});
    const jfUser = await waitFor(
      'the watch-state import to inspect Jellyfin',
      async () => {
        const view = await query('api/watchImport:users');
        if (view.source.status !== 'ready') return undefined;
        return view.users.find((u: Any) => u.username === JELLYFIN_ALICE.username);
      },
      120_000,
      500,
    );
    expect(jfUser).toMatchObject({
      username: JELLYFIN_ALICE.username,
      suggestedViewerId: aliceViewerId,
      resumeCount: 1,
      watchedCount: 1,
    });
    const started = await mutation('api/watchImport:start', { mapping: { [jfUser.id]: aliceViewerId } });
    expect(started).toEqual({ jobId: expect.any(String) });
    const status = await waitFor(
      'the watch-state import to finish',
      async () => {
        const s = await query('api/watchImport:status');
        return s.run?.state === 'done' ? s : undefined;
      },
      120_000,
      500,
    );
    expect(status.run.viewers).toEqual(expect.arrayContaining([expect.objectContaining({ viewerId: aliceViewerId, resumeImported: 1, watchedImported: 1 })]));
    const alice = accountClient(d, JELLYFIN_ALICE.username);
    await alice.signIn(JELLYFIN_ALICE.password);
    await expectViewerWatchState(alice);
    await assertStreamPlays(alice, e1);
  });
});

describe('a downgrade by restore', () => {
  test('the previous release imports the export into an emptied convex-data, and the library is as it was before the upgrade', async () => {
    // After the backup: S01E01 unmonitored, which the restore undoes.
    await mutation('api/units:setMonitored', { target: { kind: 'units', unitIds: [e1] }, monitored: false });
    expect((await unitE1()).monitored).toBe(false);

    // Restoring Convex from an export: down, copy convex-data aside, empty it, the previous files, the snapshot line.
    compose(['down', '--timeout', '5'], ['test', 'worker']);
    docker(['volume', 'create', volume('convex-data-before-restore')]);
    docker([
      'run',
      '--rm',
      '--user',
      '0:0',
      '--entrypoint',
      'cp',
      '-v',
      `${volume('convex-data')}:/from:ro`,
      '-v',
      `${volume('convex-data-before-restore')}:/to`,
      to.images.worker,
      '-a',
      '/from/.',
      '/to/',
    ]);
    docker(['volume', 'rm', volume('convex-data')]);
    useRelease(from);
    setEnv({ CONVEX_RELEASE_SNAPSHOT: `/backups/${exported}` });
    compose(['up', '-d', '--wait'], ['test', 'worker']);
    setEnv({ CONVEX_RELEASE_SNAPSHOT: '' });
    afterRestore(d);

    expect(deploymentVariable(d.env, 'CONVEX_RELEASE_VERSION')).toBe(from.version);
    // The accounts came back with the export: the admin signs in with the same password.
    await d.admin.signIn(ADMIN.password);
    expect(await unitE1()).toMatchObject({ unitId: e1, state: 'ready', monitored: true });
    // The data from before the upgrade: the same Grabs with the kinds they had then (none on a release older than 0004_grab_kind).
    expect(grabKinds()).toEqual(grabsBefore);
    // The kept copy is still there for the user to remove.
    expect(docker(['volume', 'ls', '-q', '--filter', `name=${volume('convex-data-before-restore')}`])).toBe(volume('convex-data-before-restore'));
  });

  test('a later start without the snapshot line keeps the data: a snapshot is imported only into an empty deployment', async () => {
    compose(['up', '-d', '--wait', '--force-recreate', 'backend']);
    expect(await unitE1()).toMatchObject({ unitId: e1, monitored: true });
  });
});

test('every project image carries /licenses', () => {
  const list = (image: string) => docker(['run', '--rm', '--entrypoint', 'ls', image, '/licenses']).split('\n').sort();
  expect(list(to.images.backend)).toEqual(['LICENSE', 'THIRD_PARTY_NOTICES.md']);
  expect(list(to.images.web)).toEqual(['LICENSE', 'THIRD_PARTY_NOTICES.md']);
  expect(list(to.images.worker)).toEqual(['LICENSE', 'THIRD_PARTY_NOTICES.md', 'ffmpeg-configure.txt', 'packages.txt']);
  const configure = docker(['run', '--rm', '--entrypoint', 'cat', to.images.worker, '/licenses/ffmpeg-configure.txt']);
  expect(configure).toContain('--enable-gpl');
  expect(configure).not.toContain('--enable-nonfree');
});
