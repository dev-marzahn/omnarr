import {
  PlayerLibrary,
  PlayerLibraryRequest,
  PlayerUnit,
  PlayerUnitRequest,
  PlayerWork,
  PlayerWorkRequest,
  PlayResult,
  SavePositionRequest,
  SetWatchedRequest,
  WatchResult,
} from '@omnarr/contracts';

import { viewerMutation, viewerQuery } from '../lib/functions';
import { playerLibrary, playerUnit, playerWork } from '../player/library';
import { playInfo } from '../player/play';
import { savePosition as savePositionOf, setWatched as setWatchedOf } from '../player/watch';

export const library = viewerQuery({
  args: PlayerLibraryRequest.shape,
  returns: PlayerLibrary,
  handler: async (ctx, { kind }) => ({ works: await playerLibrary(ctx, ctx.viewer.id, kind) }),
});

export const work = viewerQuery({
  args: PlayerWorkRequest.shape,
  returns: PlayerWork.nullable(),
  handler: (ctx, { workId }) => playerWork(ctx, ctx.viewer.id, workId),
});

export const unit = viewerQuery({
  args: PlayerUnitRequest.shape,
  returns: PlayerUnit.nullable(),
  handler: (ctx, { unitId }) => playerUnit(ctx, ctx.viewer.id, unitId),
});

export const play = viewerMutation({
  args: PlayerUnitRequest.shape,
  returns: PlayResult,
  handler: (ctx, { unitId }) => playInfo(ctx, ctx.viewer.id, unitId, Date.now()),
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
