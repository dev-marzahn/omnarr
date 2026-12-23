import {
  CreateViewerResult,
  FirstRunStep,
  ResetViewerPasswordResult,
  Role,
  ViewerDto,
  type RenameViewerResult,
  type ViewerAccountError,
} from '@omnarr/contracts';
import { zodToConvex } from 'convex-helpers/server/zod4';
import { v } from 'convex/values';

import { components, internal } from '../_generated/api';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import { forgetViewerDevices, signOutViewerFromAllDevices } from '../devices/cleanup';
import {
  createPasswordAccount,
  deleteAccount,
  displayNameOf,
  everyUser,
  findUser,
  renameAccount,
  replacePassword,
  usernameTaken,
  type AuthUser,
} from '../lib/authAccounts';
import { forgetPreferences } from '../player/preferences';
import { settingsRow } from '../setup/settings';

const toDto = (user: AuthUser): ViewerDto => ViewerDto.parse({ id: user._id, username: displayNameOf(user), role: user.role, createdAt: user.createdAt });

export async function listAccounts(ctx: QueryCtx): Promise<ViewerDto[]> {
  return (await everyUser(ctx)).map(toDto).sort((a, b) => a.createdAt - b.createdAt);
}

type ViewerLookup = { viewer: AuthUser } | { error: Extract<ViewerAccountError, 'notFound' | 'notAViewer'> };

export async function viewerAccount(ctx: QueryCtx, id: string): Promise<ViewerLookup> {
  const user = await findUser(ctx, '_id', id);
  if (!user) return { error: 'notFound' };
  return user.role === Role.enum.viewer ? { viewer: user } : { error: 'notAViewer' };
}

export async function deletedAccounts(ctx: QueryCtx, ids: string[]): Promise<string[]> {
  const inFirstSetup = (await settingsRow(ctx))?.firstRun.step !== FirstRunStep.enum.done;
  return inFirstSetup ? [] : await ctx.runQuery(components.betterAuth.users.deletedAmong, { ids });
}

export const insertViewer = internalMutation({
  args: { username: v.string(), passwordHash: v.string() },
  returns: zodToConvex(CreateViewerResult),
  handler: async (ctx, { username, passwordHash }): Promise<CreateViewerResult> => {
    if (await usernameTaken(ctx, username)) return { error: 'usernameTaken' };
    return { viewer: toDto(await createPasswordAccount(ctx, { username, role: Role.enum.viewer, passwordHash })) };
  },
});

export async function renameViewer(ctx: MutationCtx, viewer: AuthUser, username: string): Promise<RenameViewerResult> {
  if (await usernameTaken(ctx, username, viewer._id)) return { error: 'usernameTaken' };
  return { viewer: toDto(await renameAccount(ctx, viewer._id, username)) };
}

export const replaceViewerPassword = internalMutation({
  args: { id: v.string(), passwordHash: v.string() },
  returns: zodToConvex(ResetViewerPasswordResult),
  handler: async (ctx, { id, passwordHash }): Promise<ResetViewerPasswordResult> => {
    const found = await viewerAccount(ctx, id);
    if ('error' in found) return found;
    if ((await replacePassword(ctx, id, passwordHash)) === 'noCredential') throw new Error(`Viewer ${id} has no password credential.`);
    await signOutViewerFromAllDevices(ctx, id);
    return { ok: true };
  },
});

export async function removeViewer(ctx: MutationCtx, viewer: AuthUser): Promise<void> {
  await deleteAccount(ctx, viewer._id);
  await forgetViewerDevices(ctx, viewer._id);
  await forgetPreferences(ctx, viewer._id);
  await ctx.scheduler.runAfter(0, internal.player.watch.forgetViewer, { viewerId: viewer._id });
}
