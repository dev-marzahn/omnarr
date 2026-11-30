// Better Auth through the locally installed component.
import { createClient, type GenericCtx } from '@convex-dev/better-auth';
import { Role } from '@omnarr/contracts';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { z } from 'zod';

import { components, internal } from './_generated/api';
import type { DataModel } from './_generated/dataModel';
import { baseAuthOptions } from './authOptions';
import authSchema from './betterAuth/schema';

export const authComponent = createClient<DataModel, typeof authSchema>(components.betterAuth, {
  local: { schema: authSchema },
});

/**
 * The address an account gets when it has no email: Better Auth requires one,
 * sign-in is by username, and the `.invalid` TLD can't receive mail. Never
 * shown in the UI. For the first-run admin creation.
 */
export const syntheticEmail = (username: string): string => `${username.toLowerCase()}@users.invalid`;

function refuseAdminPluginEndpoints(path: string) {
  if (path.startsWith('/admin/')) throw new APIError('FORBIDDEN', { message: 'Accounts change only through api.viewers.' });
}

const JellyfinAdmin = z.object({ id: z.string(), username: z.string(), role: z.literal(Role.enum.admin) });

export const createAuthOptions = (ctx: GenericCtx<DataModel>) =>
  ({
    ...baseAuthOptions(),
    database: authComponent.adapter(ctx),
    hooks: {
      before: createAuthMiddleware(async (hook) => {
        refuseAdminPluginEndpoints(hook.path);
        if (hook.path !== '/change-password' || !hook.body || typeof hook.body !== 'object') return;
        // Set on the parsed body itself: a returned context's body doesn't reach the endpoint here.
        (hook.body as { revokeOtherSessions?: boolean }).revokeOtherSessions = true;
      }),
      // The Jellyfin admin shares the platform admin's password, so a change
      // is pushed to Jellyfin by a maintenance job. The plaintext
      // lives only in that job's payload, which is cleared when the job ends.
      after: createAuthMiddleware(async (hook) => {
        if (hook.path !== '/change-password') return;
        const session = hook.context.newSession ?? hook.context.session;
        const newPassword: unknown = hook.body?.newPassword;
        const admin = JellyfinAdmin.safeParse(session?.user);
        if (!admin.success || typeof newPassword !== 'string' || !('runMutation' in ctx)) return;
        await ctx.runMutation(internal.jobs.queue.enqueuePasswordPush, { userId: admin.data.id, username: admin.data.username, newPassword });
      }),
    },
  }) satisfies BetterAuthOptions;

export const createAuth = (ctx: GenericCtx<DataModel>) => betterAuth(createAuthOptions(ctx));
