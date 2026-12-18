import { createHash } from 'node:crypto';

import type { ViewerDto } from '@omnarr/contracts';
import { beforeEach, describe, expect, test } from 'vite-plus/test';
import { z } from 'zod';

import { api, components } from '../convex/_generated/api';
import { setup, shippedProfile, type Backend } from './setup';
import { probeViewer, viewerProbe } from './viewerProbe';

let t: Backend;
let admin: ReturnType<Backend['withIdentity']>;
let adminId: string;

const ORIGIN = 'http://192.168.1.20:3000';
const json = { 'content-type': 'application/json', origin: ORIGIN };

beforeEach(() => {
  process.env.SETUP_PASSWORD_HASH = createHash('sha256').update('setup-pw').digest('hex');
  process.env.BETTER_AUTH_SECRET = 'test-better-auth-secret-0123456789abcdef';
  process.env.CONVEX_SITE_URL = 'http://127.0.0.1:3211';
});

const seedAdmin = async () => {
  t = setup(viewerProbe);
  const now = Date.now();
  adminId = await t.run(async (ctx) => {
    await ctx.db.insert('releaseProfiles', shippedProfile());
    const created: { _id: string } = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: {
          name: 'Leon',
          email: 'leon@omnarr.invalid',
          emailVerified: true,
          username: 'leon',
          displayUsername: 'Leon',
          role: 'admin',
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    return created._id;
  });
  admin = await sessionFor(adminId);
};

const seedAdminWithPassword = async () => {
  t = setup(viewerProbe);
  await t.run((ctx) => ctx.db.insert('releaseProfiles', shippedProfile()));
  await t.action(api.api.setup.createAdmin, { setupPassword: 'setup-pw', username: 'Leon', password: 'admin-password', locale: 'en-US' });
  adminId = (await userNamed('leon'))!._id;
  admin = await sessionFor(adminId);
};

const UserPage = z.object({ page: z.array(z.object({ _id: z.string(), role: z.string().nullish(), username: z.string().nullish() })) });

const userNamed = (username: string) =>
  t.run(
    async (ctx) =>
      UserPage.parse(
        await ctx.runQuery(components.betterAuth.adapter.findMany, {
          model: 'user',
          where: [{ field: 'username', value: username }],
          paginationOpts: { numItems: 1, cursor: null },
        }),
      ).page[0] ?? null,
  );

const RowPage = z.object({ page: z.array(z.object({ _id: z.string() })) });

const rows = (model: 'session' | 'account' | 'user', userId: string) =>
  t.run(
    async (ctx) =>
      RowPage.parse(
        await ctx.runQuery(components.betterAuth.adapter.findMany, {
          model,
          where: [{ field: model === 'user' ? '_id' : 'userId', value: userId }],
          paginationOpts: { numItems: 100, cursor: null },
        }),
      ).page,
  );

async function sessionFor(userId: string) {
  const sessionId = await t.run(async (ctx) => {
    const now = Date.now();
    const session: { _id: string } = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: 'session', data: { userId, token: `token-${userId}-${now}`, expiresAt: now + 3_600_000, createdAt: now, updatedAt: now } },
    });
    return session._id;
  });
  return t.withIdentity({ subject: userId, sessionId });
}

const signIn = (username: string, password: string) =>
  t.fetch('/api/auth/sign-in/username', { method: 'POST', headers: { ...json, 'better-auth-cookie': '' }, body: JSON.stringify({ username, password }) });

const cookieOf = (response: Response) =>
  response.headers
    .get('set-better-auth-cookie')!
    .split(/,\s*(?=[^;,=\s]+=)/)
    .map((part) => part.split(';')[0]!.trim())
    .join('; ');

async function createViewer(username: string, password = 'viewer-password'): Promise<ViewerDto> {
  const result = await admin.action(api.api.viewers.create, { username, password });
  if (!('viewer' in result)) throw new Error(`not created: ${result.error}`);
  return result.viewer;
}

describe('viewer management', () => {
  beforeEach(seedAdmin);

  describe('roles', () => {
    test('the first-run Admin stays an Admin, and a created account is a Viewer', async () => {
      const viewer = await createViewer('Mara');
      expect(await admin.query(api.api.viewers.list, {})).toEqual([
        { id: adminId, username: 'Leon', role: 'admin', createdAt: expect.any(Number) },
        { id: viewer.id, username: 'Mara', role: 'viewer', createdAt: expect.any(Number) },
      ]);
    });

    test('an account whose role is neither admin nor viewer fails the list loudly instead of vanishing from it', async () => {
      await t.run(async (ctx) => {
        const now = Date.now();
        await ctx.runMutation(components.betterAuth.adapter.create, {
          input: {
            model: 'user',
            data: { name: 'odd', username: 'odd', email: 'odd@users.invalid', emailVerified: false, role: 'user', createdAt: now, updatedAt: now },
          },
        });
      });
      await expect(admin.query(api.api.viewers.list, {})).rejects.toThrow(/role/);
    });

    test('nobody signs up', async () => {
      const response = await t.fetch('/api/auth/sign-up/email', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ email: 'new@users.invalid', password: 'a-long-password', name: 'new' }),
      });
      expect(response.status).not.toBe(200);
      expect(await userNamed('new')).toBeNull();
    });

    test("a Viewer's password change pushes nothing to Jellyfin", async () => {
      await createViewer('Mara', 'viewer-password');
      const pushesBefore = await passwordPushes();
      const cookie = cookieOf(await signIn('mara', 'viewer-password'));
      const change = await t.fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { ...json, 'better-auth-cookie': cookie },
        body: JSON.stringify({ currentPassword: 'viewer-password', newPassword: 'another-password' }),
      });
      expect(change.status).toBe(200);
      expect(await passwordPushes()).toEqual(pushesBefore);
    });
  });

  const passwordPushes = () =>
    t.run(async (ctx) =>
      (await ctx.db.query('jobs').collect())
        .filter((job) => job.payload?.class === 'maintenance' && job.payload.action === 'pushJellyfinPassword')
        .map((job) => job._id),
    );

  describe('create', () => {
    test('a created Viewer signs in with their password', async () => {
      await createViewer('Mara', 'viewer-password');
      expect((await signIn('mara', 'viewer-password')).status).toBe(200);
      expect((await signIn('mara', 'wrong-password')).status).not.toBe(200);
    });

    test('usernames are unique whatever their case, and the rules are the first run’s', async () => {
      await createViewer('Mara');
      expect(await admin.action(api.api.viewers.create, { username: 'MARA', password: 'viewer-password' })).toEqual({ error: 'usernameTaken' });
      expect(await admin.action(api.api.viewers.create, { username: 'leon', password: 'viewer-password' })).toEqual({ error: 'usernameTaken' });
      expect(await admin.action(api.api.viewers.create, { username: 'no spaces', password: 'viewer-password' })).toEqual({ error: 'invalidUsername' });
      expect(await admin.action(api.api.viewers.create, { username: 'Kim', password: 'short' })).toEqual({ error: 'weakPassword' });
    });

    test('a Viewer cannot manage accounts', async () => {
      const viewer = await createViewer('Mara');
      const asViewer = await sessionFor(viewer.id);
      await expect(asViewer.query(api.api.viewers.list, {})).rejects.toThrow(/unauthorized/);
      await expect(asViewer.action(api.api.viewers.create, { username: 'Kim', password: 'viewer-password' })).rejects.toThrow(/unauthorized/);
      await expect(asViewer.mutation(api.api.viewers.remove, { id: viewer.id })).rejects.toThrow(/unauthorized/);
    });
  });

  describe('rename', () => {
    test('renames a Viewer, who then signs in under the new name', async () => {
      const viewer = await createViewer('Mara');
      expect(await admin.mutation(api.api.viewers.rename, { id: viewer.id, username: 'MaraK' })).toEqual({ viewer: { ...viewer, username: 'MaraK' } });
      expect((await signIn('marak', 'viewer-password')).status).toBe(200);
      expect(await userNamed('mara')).toBeNull();
    });

    test('a Viewer may change only the case of their own name; a taken, invalid or unknown one is refused', async () => {
      const viewer = await createViewer('Mara');
      await createViewer('Kim');
      expect(await admin.mutation(api.api.viewers.rename, { id: viewer.id, username: 'MARA' })).toMatchObject({ viewer: { username: 'MARA' } });
      expect(await admin.mutation(api.api.viewers.rename, { id: viewer.id, username: 'kim' })).toEqual({ error: 'usernameTaken' });
      expect(await admin.mutation(api.api.viewers.rename, { id: viewer.id, username: 'a b' })).toEqual({ error: 'invalidUsername' });
      await admin.mutation(api.api.viewers.remove, { id: viewer.id });
      expect(await admin.mutation(api.api.viewers.rename, { id: viewer.id, username: 'Mara' })).toEqual({ error: 'notFound' });
    });

    test("the Admin's account is not renamed here: its name is Jellyfin's admin too", async () => {
      expect(await admin.mutation(api.api.viewers.rename, { id: adminId, username: 'Other' })).toEqual({ error: 'notAViewer' });
      expect(await userNamed('leon')).not.toBeNull();
    });
  });

  describe('resetPassword', () => {
    test('the new password signs in, the old one no longer does, and every session of theirs ends', async () => {
      const viewer = await createViewer('Mara', 'viewer-password');
      const asViewer = await sessionFor(viewer.id);
      expect(await admin.action(api.api.viewers.resetPassword, { id: viewer.id, password: 'fresh-password' })).toEqual({ ok: true });
      expect((await signIn('mara', 'viewer-password')).status).not.toBe(200);
      expect((await signIn('mara', 'fresh-password')).status).toBe(200);
      await expect(asViewer.query(probeViewer, {})).rejects.toThrow(/unauthorized/);
    });
  });

  describe('remove', () => {
    test('removing a Viewer ends their sessions at once and deletes their account and credential', async () => {
      const viewer = await createViewer('Mara');
      const asViewer = await sessionFor(viewer.id);
      expect(await asViewer.query(probeViewer, {})).toEqual({ id: viewer.id, role: 'viewer' });

      expect(await admin.mutation(api.api.viewers.remove, { id: viewer.id })).toEqual({ ok: true });
      await expect(asViewer.query(probeViewer, {})).rejects.toThrow(/unauthorized/);
      expect(await rows('session', viewer.id)).toEqual([]);
      expect(await rows('account', viewer.id)).toEqual([]);
      expect(await rows('user', viewer.id)).toEqual([]);
      expect((await signIn('mara', 'viewer-password')).status).not.toBe(200);
      expect((await admin.query(api.api.viewers.list, {})).map((account) => account.username)).toEqual(['Leon']);
    });

    test('the Admin cannot remove themself, nor any Admin, so the last Admin stays', async () => {
      expect(await admin.mutation(api.api.viewers.remove, { id: adminId })).toEqual({ error: 'notAViewer' });
      expect(await admin.query(probeViewer, {})).toEqual({ id: adminId, role: 'admin' });
    });

    test('an unknown id is refused', async () => {
      const viewer = await createViewer('Mara');
      await admin.mutation(api.api.viewers.remove, { id: viewer.id });
      expect(await admin.mutation(api.api.viewers.remove, { id: viewer.id })).toEqual({ error: 'notFound' });
    });
  });
});

describe('with admin password', () => {
  beforeEach(seedAdminWithPassword);

  test("the auth plugin's admin endpoints are refused, so no account changes role behind api.viewers", async () => {
    const viewer = await createViewer('Mara');
    const cookie = cookieOf(await signIn('leon', 'admin-password'));
    const setRole = await t.fetch('/api/auth/admin/set-role', {
      method: 'POST',
      headers: { ...json, 'better-auth-cookie': cookie },
      body: JSON.stringify({ userId: adminId, role: 'viewer' }),
    });
    expect(setRole.status).toBe(403);
    const remove = await t.fetch('/api/auth/admin/remove-user', {
      method: 'POST',
      headers: { ...json, 'better-auth-cookie': cookie },
      body: JSON.stringify({ userId: viewer.id }),
    });
    expect(remove.status).toBe(403);
    expect((await userNamed('leon'))!.role).toBe('admin');
    expect(await userNamed('mara')).not.toBeNull();
  });

  test("a weak password and the Admin's own account are refused", async () => {
    const viewer = await createViewer('Mara');
    expect(await admin.action(api.api.viewers.resetPassword, { id: viewer.id, password: 'short' })).toEqual({ error: 'weakPassword' });
    expect(await admin.action(api.api.viewers.resetPassword, { id: adminId, password: 'fresh-password' })).toEqual({ error: 'notAViewer' });
    expect((await signIn('leon', 'admin-password')).status).toBe(200);
  });
});
