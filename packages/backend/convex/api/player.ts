import {
  DeletedAccounts,
  DeletedAccountsRequest,
  OfflineLinksResult,
  PlayerHome,
  PlayerLibrary,
  PlayerLibraryRequest,
  PlayerNext,
  PlayerUnit,
  PlayerUnitRequest,
  PlayerWork,
  PlayerWorkRequest,
  PlayResult,
  SaveOfflineWatchRequest,
  SaveOfflineWatchResult,
  SavePositionRequest,
  SetWatchedRequest,
  WatchResult,
} from '@omnarr/contracts';

import { anyCallerQuery, viewerMutation, viewerQuery } from '../lib/functions';
import { playerHome } from '../player/home';
import { playerLibrary, playerNext, playerUnit, playerWork } from '../player/library';
import { saveOfflineWatch as saveOfflineWatchOf } from '../player/offlineWatch';
import { offlineLinksOf, playInfo } from '../player/play';
import { savePosition as savePositionOf, setWatched as setWatchedOf } from '../player/watch';
import { deletedAccounts as deletedAccountsOf } from '../viewers/accounts';

export const home = viewerQuery({
  args: {},
  returns: PlayerHome,
  handler: (ctx) => playerHome(ctx, ctx.viewer.id, Date.now()),
});

export const library = viewerQuery({
  args: PlayerLibraryRequest.shape,
  returns: PlayerLibrary,
  handler: async (ctx, { kind }) => ({ works: await playerLibrary(ctx, ctx.viewer.id, kind, Date.now()) }),
});

export const work = viewerQuery({
  args: PlayerWorkRequest.shape,
  returns: PlayerWork.nullable(),
  handler: (ctx, { workId }) => playerWork(ctx, ctx.viewer.id, workId, Date.now()),
});

export const unit = viewerQuery({
  args: PlayerUnitRequest.shape,
  returns: PlayerUnit.nullable(),
  handler: (ctx, { unitId }) => playerUnit(ctx, ctx.viewer.id, unitId, Date.now()),
});

export const next = viewerQuery({
  args: PlayerUnitRequest.shape,
  returns: PlayerNext.nullable(),
  handler: (ctx, { unitId }) => playerNext(ctx, ctx.viewer.id, unitId, Date.now()),
});

export const play = viewerMutation({
  args: PlayerUnitRequest.shape,
  returns: PlayResult,
  handler: (ctx, { unitId }) => playInfo(ctx, ctx.viewer.id, unitId, Date.now()),
});

export const offlineLinks = viewerMutation({
  args: PlayerUnitRequest.shape,
  returns: OfflineLinksResult,
  handler: (ctx, { unitId }) => offlineLinksOf(ctx, ctx.viewer.id, unitId, Date.now()),
});

export const savePosition = viewerMutation({
  args: SavePositionRequest.shape,
  returns: WatchResult,
  handler: (ctx, { unitId, seconds }) => savePositionOf(ctx, { viewerId: ctx.viewer.id, unitId }, seconds),
});

export const setWatched = viewerMutation({
  args: SetWatchedRequest.shape,
  returns: WatchResult,
  handler: (ctx, { unitId, watched }) => setWatchedOf(ctx, { viewerId: ctx.viewer.id, unitId }, watched),
});

export const saveOfflineWatch = viewerMutation({
  args: SaveOfflineWatchRequest.shape,
  returns: SaveOfflineWatchResult,
  handler: (ctx, { entries }) => saveOfflineWatchOf(ctx, ctx.viewer.id, entries),
});

export const deletedAccounts = anyCallerQuery({
  args: DeletedAccountsRequest.shape,
  returns: DeletedAccounts,
  handler: (ctx, { viewerIds }) => deletedAccountsOf(ctx, viewerIds),
});
