import type { UnitState } from '@omnarr/contracts';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';

const PLAYABLE_STATES: ReadonlySet<UnitState> = new Set(['preparing', 'ready', 'notInTargetFormat']);

export const isPlayable = (unit: Pick<Doc<'units'>, 'derivedState'>): boolean => PLAYABLE_STATES.has(unit.derivedState);

export type LibraryVersion = Exclude<Doc<'fileVersions'>, { kind: 'rung' }>;

export async function libraryVersionsOf(ctx: QueryCtx, unitId: Id<'units'>): Promise<LibraryVersion[]> {
  const versions = await ctx.db
    .query('fileVersions')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .collect();
  return versions.filter((version): version is LibraryVersion => version.kind !== 'rung');
}

export async function primaryVersionsOf(ctx: QueryCtx, unitId: Id<'units'>): Promise<LibraryVersion[]> {
  return (await libraryVersionsOf(ctx, unitId)).filter((version) => version.kind === 'primary');
}

export const isPlayableFile = (file: Doc<'files'> | null): file is Doc<'files'> => file !== null && file.missingSince === undefined && file.probe !== undefined;

export async function primaryFileOf(ctx: QueryCtx, unitId: Id<'units'>): Promise<Doc<'files'> | null> {
  const newestFirst = (await libraryVersionsOf(ctx, unitId)).reverse();
  for (const version of newestFirst) {
    if (version.kind !== 'primary') continue;
    const file = await ctx.db.get(version.fileId);
    if (isPlayableFile(file)) return file;
  }
  return null;
}

export const durationSecondsOf = (file: Doc<'files'>): number | null => (file.probe?.durationMs === undefined ? null : file.probe.durationMs / 1000);
