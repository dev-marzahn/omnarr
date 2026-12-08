// The admin account: first run's `createAdminRecord`, which does
// all of admin creation in one transaction, and the reset command's action.
import { CreateAdminResult, Role } from '@omnarr/contracts';
import { hashPassword } from 'better-auth/crypto';
import { zodToConvex } from 'convex-helpers/server/zod4';
import { v } from 'convex/values';

import { internal } from '../_generated/api';
import { internalAction, internalMutation } from '../_generated/server';
import { createPasswordAccount, replacePassword } from '../lib/authAccounts';
import { constantTimeEqual } from '../lib/functions';
import { limits } from '../lib/limits';
import { ensureSettings } from '../metadata/keys';
import { ensureSettingsRow, settingsRow } from './settings';

export const createAdminRecord = internalMutation({
  args: {
    setupPasswordHash: v.string(),
    username: v.string(),
    email: v.optional(v.string()),
    passwordHash: v.string(),
    locale: v.string(),
  },
  returns: zodToConvex(CreateAdminResult),
  handler: async (ctx, { setupPasswordHash, username, email, passwordHash, locale }) => {
    const row = await ensureSettingsRow(ctx);
    if (row.adminUserId) return { error: 'adminExists' as const };
    const now = Date.now();
    const failures = row.setupPasswordFailures;
    if (failures?.lockedUntil && failures.lockedUntil > now) return { error: 'locked' as const, until: failures.lockedUntil };
    if (!constantTimeEqual(setupPasswordHash, process.env.SETUP_PASSWORD_HASH ?? '')) {
      const count = (failures?.lockedUntil ? 0 : (failures?.count ?? 0)) + 1;
      const locked = count >= limits().setupPasswordAttempts;
      await ctx.db.patch(row._id, { setupPasswordFailures: locked ? { count: 0, lockedUntil: now + limits().setupLockMs } : { count } });
      return { error: 'wrongSetupPassword' as const };
    }

    const user = await createPasswordAccount(ctx, { username, email, role: Role.enum.admin, passwordHash });
    await ctx.db.patch(row._id, { adminUserId: user._id, firstRun: { step: 'address' }, setupPasswordFailures: undefined });

    // One playback profile row for both, which setupDefaults splits later in the first run.
    const profile = (await ctx.db.query('releaseProfiles').collect()).find((candidate) => candidate.shippedKey === 'web-1080p');
    if (!profile) throw new Error("createAdmin: the web-1080p profile is missing; the backend's reference seeds haven't run");
    const playbackProfileId = await ctx.db.insert('playbackProfiles', { name: 'Series' });
    for (const [kind, label] of [
      ['series', 'Series'],
      ['movies', 'Movies'],
    ] as const)
      await ctx.db.insert('libraries', { kind, name: label, rootPath: `/data/library/${kind}`, playbackProfileId, defaultReleaseProfileId: profile._id });

    const metadata = await ensureSettings(ctx);
    await ctx.db.patch(metadata._id, { language: locale });
    return { ok: true as const };
  },
});

export const applyPasswordReset = internalMutation({
  args: { passwordHash: v.string() },
  returns: v.null(),
  handler: async (ctx, { passwordHash }) => {
    const adminUserId = (await settingsRow(ctx))?.adminUserId;
    if (!adminUserId) throw new Error('No admin exists yet: create it in the web app first.');
    if ((await replacePassword(ctx, adminUserId, passwordHash)) === 'noCredential') throw new Error('The admin has no password credential.');
    return null;
  },
});

/** `reset-admin-password`'s call, with the admin key only. */
export const resetAdminPassword = internalAction({
  args: { password: v.string() },
  returns: v.null(),
  handler: async (ctx, { password }) => {
    await ctx.runMutation(internal.setup.admin.applyPasswordReset, { passwordHash: await hashPassword(password) });
    return null;
  },
});
