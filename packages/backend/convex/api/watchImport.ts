import {
  Ack,
  WatchImportDismissResult,
  WatchImportMappingRequest,
  WatchImportStartResult,
  WatchImportStatusResponse,
  WatchImportUsersResponse,
} from '@omnarr/contracts';

import { adminMutation, adminQuery } from '../lib/functions';
import { buildStatusView, buildUsersView, dismissWatchImport, enqueueInspect, saveWatchImportMapping, startWatchImport } from '../watchImport/state';

export const users = adminQuery({
  args: {},
  returns: WatchImportUsersResponse,
  handler: (ctx) => buildUsersView(ctx),
});

export const status = adminQuery({
  args: {},
  returns: WatchImportStatusResponse,
  handler: (ctx) => buildStatusView(ctx),
});

export const saveMapping = adminMutation({
  args: WatchImportMappingRequest.shape,
  returns: Ack,
  handler: async (ctx, { mapping }) => {
    await saveWatchImportMapping(ctx, mapping);
    return null;
  },
});

export const start = adminMutation({
  args: WatchImportMappingRequest.shape,
  returns: WatchImportStartResult,
  handler: (ctx, { mapping }) => startWatchImport(ctx, mapping),
});

export const refresh = adminMutation({
  args: {},
  returns: Ack,
  handler: async (ctx) => {
    await enqueueInspect(ctx);
    return null;
  },
});

export const dismiss = adminMutation({
  args: {},
  returns: WatchImportDismissResult,
  handler: (ctx) => dismissWatchImport(ctx),
});
