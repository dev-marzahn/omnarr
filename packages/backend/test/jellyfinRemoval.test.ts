import { createHash } from 'node:crypto';

import { runToCompletion } from '@convex-dev/migrations';
import migrationsComponent from '@convex-dev/migrations/test';
import { PROTOCOL_VERSION, Role } from '@omnarr/contracts';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { describe, expect, test } from 'vite-plus/test';

import { api, components, internal } from '../convex/_generated/api';
import { createPasswordAccount } from '../convex/lib/authAccounts';
import { seedFile, seedShow, seedUnit, WEBDL_PROBE } from './fakePrepare';
import { capabilities, seedLibraries, setup, shippedProfile } from './setup';

describe('Jellyfin removal migrations', () => {
  test('deletes jellyfinServer and playbackReports, ends setup and password-push jobs, resolves Jellyfin issues, is idempotent, and preserves accounts, watch states, files and Primaries', async () => {
    const t = setup();
    migrationsComponent.register(t, 'migrations');
    const libraries = await seedLibraries(t);
    const workId = await seedShow(t, libraries);
    const unitId = await seedUnit(t, workId, 1, 'Pilot');
    const { fileId, versionIds } = await seedFile(t, { unitIds: [unitId], probe: WEBDL_PROBE, fits: true });
    const versionId = versionIds[0]!;

    const adminHash = await hashPassword('admin-secret-pw');
    const viewerHash = await hashPassword('viewer-secret-pw');

    const seeded = await t.run(async (ctx) => {
      const admin = await createPasswordAccount(ctx, { username: 'leon', role: Role.enum.admin, passwordHash: adminHash });
      const viewer = await createPasswordAccount(ctx, { username: 'anna', role: Role.enum.viewer, passwordHash: viewerHash });

      const watchStateId = await ctx.db.insert('watchStates', {
        viewerId: viewer._id,
        unitId,
        positionSeconds: 420,
        watched: false,
        updatedAt: 1_700_000_000_000,
      });

      const serverId = await ctx.db.insert('jellyfinServer', {
        state: 'ready',
        steps: [],
        locale: { uiCulture: 'en-US', metadataCountry: 'US', metadataLanguage: 'en' },
        apiKey: 'secret-key',
        libraries: [],
        ownerUserId: admin._id,
      });
      const reportId = await ctx.db.insert('playbackReports', {
        owner: admin._id,
        deviceId: 'dev-1',
        deviceName: 'Tablet',
        client: 'Jellyfin Web',
        itemRef: 'item-1',
        unitId,
        method: 'directPlay',
        reasons: [],
        rawReasons: [],
        open: true,
        startedAt: 1_700_000_000_000,
      });

      const sessionId = await ctx.db.insert('workerSessions', {
        workerId: 'w1',
        accepted: true,
        protocolVersion: PROTOCOL_VERSION,
        capabilities,
        connectedAt: 1,
        lastSeenAt: 1,
      });

      const setupJobId = await ctx.db.insert('jobs', {
        class: 'maintenance',
        payload: {
          class: 'maintenance',
          action: 'setupJellyfin',
          mode: 'firstRun',
          admin: { username: 'leon', password: 'admin-secret-pw' },
          locale: { uiCulture: 'en-US', metadataCountry: 'US', metadataLanguage: 'en' },
          libraries: [],
          remoteAccess: true,
        },
        idempotencyKey: 'setupJellyfin:firstRun',
        status: 'queued',
        attempt: 0,
        maxAttempts: 3,
        leaseEpoch: 0,
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });
      const pushJobId = await ctx.db.insert('jobs', {
        class: 'maintenance',
        payload: {
          class: 'maintenance',
          action: 'pushJellyfinPassword',
          username: 'leon',
          newPassword: 'admin-secret-pw',
        },
        idempotencyKey: `pushJellyfinPassword:${admin._id}:0`,
        status: 'leased',
        attempt: 1,
        maxAttempts: 3,
        leaseOwner: sessionId,
        leaseEpoch: 1,
        leaseExpiresAt: Date.now() + 60_000,
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });
      await ctx.db.insert('jobProgress', { jobId: pushJobId, fraction: 0.5, detail: 'pushing', updatedAt: Date.now() });

      const keepJobId = await ctx.db.insert('jobs', {
        class: 'maintenance',
        payload: { class: 'maintenance', action: 'buildSupportBundle' },
        idempotencyKey: 'bundle:1',
        status: 'queued',
        attempt: 0,
        maxAttempts: 3,
        leaseEpoch: 0,
        protocolVersion: PROTOCOL_VERSION,
        cancelRequested: false,
      });

      const setupIssueId = await ctx.db.insert('issues', {
        scope: 'system',
        failureCode: 'jellyfinSetupNeeded',
        class: 'system',
        state: 'open',
        fixActions: ['rerunJellyfinSetup'],
        detail: 'Setup failed',
      });
      const pushIssueId = await ctx.db.insert('issues', {
        scope: 'system',
        failureCode: 'jellyfinPasswordNotPushed',
        class: 'system',
        state: 'open',
        fixActions: ['rerunJellyfinSetup'],
        detail: 'Password not pushed',
      });
      const unrelatedIssueId = await ctx.db.insert('issues', {
        scope: 'unit',
        unitId,
        failureCode: 'fileMissing',
        class: 'system',
        state: 'open',
        fixActions: ['searchAndPick'],
        detail: 'File missing',
      });

      return {
        adminId: admin._id,
        viewerId: viewer._id,
        watchStateId,
        serverId,
        reportId,
        setupJobId,
        pushJobId,
        keepJobId,
        setupIssueId,
        pushIssueId,
        unrelatedIssueId,
      };
    });

    const runMigrations = async (opts?: { cursor?: string | null }) => {
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0015_clear_jellyfin_server'].default, opts));
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0016_clear_playback_reports'].default, opts));
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0017_cancel_jellyfin_jobs'].default, opts));
      await t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations['0018_resolve_jellyfin_issues'].default, opts));
    };

    const snapshot = () =>
      t.run(async (ctx) => ({
        servers: await ctx.db.query('jellyfinServer').collect(),
        reports: await ctx.db.query('playbackReports').collect(),
        setupJob: await ctx.db.get(seeded.setupJobId),
        pushJob: await ctx.db.get(seeded.pushJobId),
        keepJob: await ctx.db.get(seeded.keepJobId),
        progress: await ctx.db.query('jobProgress').collect(),
        setupIssue: await ctx.db.get(seeded.setupIssueId),
        pushIssue: await ctx.db.get(seeded.pushIssueId),
        unrelatedIssue: await ctx.db.get(seeded.unrelatedIssueId),
        watchState: await ctx.db.get(seeded.watchStateId),
        file: await ctx.db.get(fileId),
        version: await ctx.db.get(versionId),
      }));

    await runMigrations();
    const first = await snapshot();

    expect(first.servers).toEqual([]);
    expect(first.reports).toEqual([]);
    expect(first.setupJob?.status).toBe('cancelled');
    expect(first.setupJob?.payload).toBeUndefined();
    expect(first.pushJob?.status).toBe('cancelled');
    expect(first.pushJob?.payload).toBeUndefined();
    expect(first.pushJob?.leaseOwner).toBeUndefined();
    expect(first.pushJob?.leaseExpiresAt).toBeUndefined();
    expect(first.keepJob).toMatchObject({ status: 'queued', payload: { class: 'maintenance', action: 'buildSupportBundle' } });
    expect(first.progress).toEqual([]);
    expect(first.setupIssue).toMatchObject({ state: 'resolved', detail: 'Setup failed — Jellyfin was removed' });
    expect(first.setupIssue?.resolvedAt).toBeTypeOf('number');
    expect(first.pushIssue).toMatchObject({ state: 'resolved', detail: 'Password not pushed — Jellyfin was removed' });
    expect(first.pushIssue?.resolvedAt).toBeTypeOf('number');
    expect(first.unrelatedIssue).toMatchObject({ state: 'open', detail: 'File missing' });

    expect(first.watchState).toMatchObject({ viewerId: seeded.viewerId, unitId, positionSeconds: 420, watched: false, updatedAt: 1_700_000_000_000 });
    expect(first.file).toBeTruthy();
    expect(first.version).toMatchObject({ kind: 'primary', fileId, unitId });

    const accounts = await t.run(
      async (ctx) =>
        (
          (await ctx.runQuery(components.betterAuth.adapter.findMany, { model: 'account', paginationOpts: { numItems: 20, cursor: null } } as never)) as {
            page: { userId: string; password: string }[];
          }
        ).page,
    );
    const adminAccount = accounts.find((a) => a.userId === seeded.adminId)!;
    const viewerAccount = accounts.find((a) => a.userId === seeded.viewerId)!;
    expect(await verifyPassword({ hash: adminAccount.password, password: 'admin-secret-pw' })).toBe(true);
    expect(await verifyPassword({ hash: viewerAccount.password, password: 'viewer-secret-pw' })).toBe(true);

    await runMigrations({ cursor: null });
    const second = await snapshot();
    expect(second).toEqual(first);
    expect(second.setupIssue?.resolvedAt).toBe(first.setupIssue?.resolvedAt);
    expect(second.setupIssue?.detail).toBe(first.setupIssue?.detail);
    expect(second.pushIssue?.resolvedAt).toBe(first.pushIssue?.resolvedAt);
    expect(second.pushIssue?.detail).toBe(first.pushIssue?.detail);
  });

  test('first run admin creation enqueues no Jellyfin jobs', async () => {
    process.env.SETUP_PASSWORD_HASH = createHash('sha256').update('setup-pw').digest('hex');
    const t = setup();
    await t.run((ctx) => ctx.db.insert('releaseProfiles', shippedProfile()));
    const created = await t.action(api.api.setup.createAdmin, {
      setupPassword: 'setup-pw',
      username: 'leon',
      password: 'the-old-password',
      locale: 'en-US',
    });
    expect(created).toEqual({ ok: true });
    expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query('jellyfinServer').collect())).toEqual([]);
  });
});
