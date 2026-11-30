import {
  CreateViewerRequest,
  CreateViewerResult,
  passwordRefusal,
  RemoveViewerRequest,
  RemoveViewerResult,
  RenameViewerRequest,
  RenameViewerResult,
  ResetViewerPasswordRequest,
  ResetViewerPasswordResult,
  usernameRefusal,
  ViewerList,
} from '@omnarr/contracts';
import { hashPassword } from 'better-auth/crypto';

import { internal } from '../_generated/api';
import { adminAction, adminMutation, adminQuery } from '../lib/functions';
import { listAccounts, removeViewer, renameViewer, viewerAccount } from '../viewers/accounts';

export const list = adminQuery({
  args: {},
  returns: ViewerList,
  handler: (ctx) => listAccounts(ctx),
});

export const create = adminAction({
  args: CreateViewerRequest.shape,
  returns: CreateViewerResult,
  handler: async (ctx, { username, password }): Promise<CreateViewerResult> => {
    const refusal = usernameRefusal(username) ?? passwordRefusal(password);
    if (refusal) return { error: refusal };
    return await ctx.runMutation(internal.viewers.accounts.insertViewer, { username, passwordHash: await hashPassword(password) });
  },
});

export const rename = adminMutation({
  args: RenameViewerRequest.shape,
  returns: RenameViewerResult,
  handler: async (ctx, { id, username }): Promise<RenameViewerResult> => {
    const refusal = usernameRefusal(username);
    if (refusal) return { error: refusal };
    const found = await viewerAccount(ctx, id);
    return 'error' in found ? found : await renameViewer(ctx, found.viewer, username);
  },
});

export const resetPassword = adminAction({
  args: ResetViewerPasswordRequest.shape,
  returns: ResetViewerPasswordResult,
  handler: async (ctx, { id, password }): Promise<ResetViewerPasswordResult> => {
    const refusal = passwordRefusal(password);
    if (refusal) return { error: refusal };
    return await ctx.runMutation(internal.viewers.accounts.replaceViewerPassword, { id, passwordHash: await hashPassword(password) });
  },
});

export const remove = adminMutation({
  args: RemoveViewerRequest.shape,
  returns: RemoveViewerResult,
  handler: async (ctx, { id }): Promise<RemoveViewerResult> => {
    const found = await viewerAccount(ctx, id);
    if ('error' in found) return found;
    await removeViewer(ctx, found.viewer);
    return { ok: true };
  },
});
