// `units.derivedState`: the only code that computes it.
// `recomputeUnits` runs whenever a Unit's entities, file versions, Issues,
// `monitored` flag, profile `fits` or its Grab's `pausedAt` change.
import { deriveUnitState, playsNow, type UnitSnapshot, type UnitState } from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { isPlayableFile, libraryVersionsOf } from '../library/primary';
import { pendingPreparationsOf } from './renditions';

/** The state a Unit starts with: nothing exists for it yet but its own fields. */
export function stateOfNewUnit(unit: { monitored: boolean; airDateUtc?: number }, now: number): UnitState {
  return deriveUnitState({ now, monitored: unit.monitored, airDateUtc: unit.airDateUtc, hasOpenIssue: false, hasPendingRendition: false, versions: [] });
}

export async function isMissing(ctx: QueryCtx, fileId: Id<'files'>): Promise<boolean> {
  return (await ctx.db.get(fileId))?.missingSince !== undefined;
}

/** Everything the Unit state rules read about one Unit, all through indexes. */
export async function unitSnapshot(ctx: QueryCtx, unit: Doc<'units'>, now: number): Promise<UnitSnapshot> {
  const grab = unit.activeGrabId ? await ctx.db.get(unit.activeGrabId) : null;
  const download =
    grab?.state === 'downloading'
      ? await ctx.db
          .query('downloads')
          .withIndex('by_grab', (q) => q.eq('grabId', grab._id))
          .filter((q) => q.eq(q.field('state'), 'active'))
          .first()
      : null;

  const openIssue = await ctx.db
    .query('issues')
    .withIndex('by_unit', (q) => q.eq('unitId', unit._id))
    .filter((q) => q.and(q.eq(q.field('state'), 'open'), q.eq(q.field('scope'), 'unit')))
    .first();

  const fileUnits = await ctx.db
    .query('fileUnits')
    .withIndex('by_unit', (q) => q.eq('unitId', unit._id))
    .collect();
  let hasPendingRendition = false;
  for (const { fileId } of fileUnits) {
    const pending = await pendingPreparationsOf(ctx, fileId).first();
    if (pending) {
      hasPendingRendition = true;
      break;
    }
  }

  const versions = await libraryVersionsOf(ctx, unit._id);
  const versionStates = await Promise.all(
    versions.map(async (version) => {
      const file = version.kind === 'primary' ? await ctx.db.get(version.fileId) : null;
      return { kind: version.kind, fits: version.fits, visible: isPlayableFile(file) };
    }),
  );

  const attempt = unit.lastSearchAttemptId ? await ctx.db.get(unit.lastSearchAttemptId) : null;

  return {
    now,
    monitored: unit.monitored,
    airDateUtc: unit.airDateUtc,
    activeGrab: grab
      ? { state: grab.state, paused: grab.pausedAt !== undefined, clientStage: download?.clientStage, ...(grab.kind ? { kind: grab.kind } : {}) }
      : undefined,
    hasOpenIssue: openIssue !== null,
    hasPendingRendition,
    versions: versionStates,
    lastSearchState: attempt?.state,
  };
}

/** Derives each Unit's state and writes it only where it changed. */
export async function recomputeUnits(ctx: MutationCtx, unitIds: Id<'units'>[]): Promise<void> {
  const now = Date.now();
  for (const unitId of new Set(unitIds)) {
    const unit = await ctx.db.get(unitId);
    if (!unit) continue;
    const update = unitUpdate(unit, await unitSnapshot(ctx, unit, now));
    if (Object.keys(update).length > 0) await ctx.db.patch(unitId, update);
  }
}

function unitUpdate(unit: Doc<'units'>, snapshot: UnitSnapshot): Partial<Pick<Doc<'units'>, 'derivedState' | 'firstPlayableAt'>> {
  const derivedState = deriveUnitState(snapshot);
  const becamePlayable = unit.firstPlayableAt === undefined && playsNow(snapshot);
  return { ...(derivedState !== unit.derivedState ? { derivedState } : {}), ...(becamePlayable ? { firstPlayableAt: snapshot.now } : {}) };
}
