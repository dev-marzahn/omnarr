// Better Auth through the locally installed component.
import { createClient, type GenericCtx } from '@convex-dev/better-auth';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';

import { components } from './_generated/api';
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
    },
  }) satisfies BetterAuthOptions;

export const createAuth = (ctx: GenericCtx<DataModel>) => betterAuth(createAuthOptions(ctx));
