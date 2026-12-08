import type { Role } from '@omnarr/contracts';
import { convexToZodFields } from 'convex-helpers/server/zod4';
import type { FunctionArgs } from 'convex/server';
import { z } from 'zod';

import { components } from '../_generated/api';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { syntheticEmail } from '../auth';
import { tables as authTables } from '../betterAuth/schema';

export const AuthUser = z.object({ ...convexToZodFields(authTables.user.validator.fields), _id: z.string() });
export type AuthUser = z.infer<typeof AuthUser>;

export const displayNameOf = (user: AuthUser): string => user.displayUsername ?? user.username ?? '';

const PasswordAccount = AuthUser.extend({ username: z.string() });
type PasswordAccount = z.infer<typeof PasswordAccount>;

const PageCursor = z.object({ isDone: z.boolean(), continueCursor: z.string() });
const UserPage = PageCursor.extend({ page: z.array(AuthUser) });

const PAGE_SIZE = 500;

type DeleteInput = FunctionArgs<typeof components.betterAuth.adapter.deleteMany>['input'];

export async function findUser(ctx: QueryCtx, field: 'username' | '_id', value: string): Promise<AuthUser | null> {
  const found: unknown = await ctx.runQuery(components.betterAuth.adapter.findOne, { model: 'user', where: [{ field, value }] });
  return found === null ? null : AuthUser.parse(found);
}

export async function everyUser(ctx: QueryCtx): Promise<AuthUser[]> {
  const users: AuthUser[] = [];
  let cursor: string | null = null;
  for (;;) {
    const result = UserPage.parse(
      await ctx.runQuery(components.betterAuth.adapter.findMany, { model: 'user', paginationOpts: { numItems: PAGE_SIZE, cursor } }),
    );
    users.push(...result.page);
    if (result.isDone) return users;
    cursor = result.continueCursor;
  }
}

async function deleteAll(ctx: MutationCtx, input: DeleteInput): Promise<void> {
  let cursor: string | null = null;
  for (;;) {
    const result = PageCursor.parse(
      await ctx.runMutation(components.betterAuth.adapter.deleteMany, { input, paginationOpts: { numItems: PAGE_SIZE, cursor } }),
    );
    if (result.isDone) return;
    cursor = result.continueCursor;
  }
}

export const endSessions = (ctx: MutationCtx, userId: string) => deleteAll(ctx, { model: 'session', where: [{ field: 'userId', value: userId }] });

export const accountNames = (username: string, email?: string) => {
  const name = username.toLowerCase();
  return { name, username: name, displayUsername: username, email: email || syntheticEmail(name) };
};

export async function usernameTaken(ctx: QueryCtx, username: string, exceptId?: string): Promise<boolean> {
  const holder = await findUser(ctx, 'username', username.toLowerCase());
  return holder !== null && holder._id !== exceptId;
}

export async function createPasswordAccount(
  ctx: MutationCtx,
  { username, email, role, passwordHash }: { username: string; email?: string | undefined; role: Role; passwordHash: string },
): Promise<PasswordAccount> {
  const now = Date.now();
  const user = PasswordAccount.parse(
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: 'user', data: { ...accountNames(username, email), emailVerified: false, role, createdAt: now, updatedAt: now } },
    }),
  );
  await ctx.runMutation(components.betterAuth.adapter.create, {
    input: {
      model: 'account',
      data: { accountId: user._id, providerId: 'credential', userId: user._id, password: passwordHash, createdAt: now, updatedAt: now },
    },
  });
  return user;
}

export async function renameAccount(ctx: MutationCtx, userId: string, username: string): Promise<AuthUser> {
  return AuthUser.parse(
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: { model: 'user', where: [{ field: '_id', value: userId }], update: { ...accountNames(username), updatedAt: Date.now() } },
    }),
  );
}

export async function replacePassword(ctx: MutationCtx, userId: string, passwordHash: string): Promise<'replaced' | 'noCredential'> {
  const updated: unknown = await ctx.runMutation(components.betterAuth.adapter.updateOne, {
    input: {
      model: 'account',
      where: [
        { field: 'userId', value: userId },
        { field: 'providerId', value: 'credential' },
      ],
      update: { password: passwordHash, updatedAt: Date.now() },
    },
  });
  if (!updated) return 'noCredential';
  await endSessions(ctx, userId);
  return 'replaced';
}

export async function deleteAccount(ctx: MutationCtx, userId: string): Promise<void> {
  await endSessions(ctx, userId);
  await deleteAll(ctx, { model: 'account', where: [{ field: 'userId', value: userId }] });
  await deleteAll(ctx, { model: 'user', where: [{ field: '_id', value: userId }] });
}
