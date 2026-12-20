import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { folderOf, activeUnitsOfFile } from '../library/naming';

export type FileContext = { file: Doc<'files'>; units: Doc<'units'>[]; work: Doc<'works'>; library: Doc<'libraries'>; profile: Doc<'playbackProfiles'> };

export async function contextOf(ctx: QueryCtx, fileId: Id<'files'>): Promise<FileContext | null> {
  const file = await ctx.db.get(fileId);
  if (!file) return null;
  const units = await activeUnitsOfFile(ctx, fileId);
  const work = units[0] ? await ctx.db.get(units[0].workId) : null;
  const library = work ? await ctx.db.get(work.libraryId) : null;
  const profile = library ? await ctx.db.get(library.playbackProfileId) : null;
  if (!work || !library || !profile) return null;
  return { file, units, work, library, profile };
}

type StorageArea = 'originals' | 'ladder';

export function twinIn(area: StorageArea, library: Pick<Doc<'libraries'>, 'rootPath' | 'kind'>, libraryFolder: string): string {
  const root = library.rootPath.replace(/\/+$/, '');
  const areaRoot = `${folderOf(folderOf(root))}/${area}/${library.kind}`;
  const underTheLibraryRoot = libraryFolder === root || libraryFolder.startsWith(`${root}/`);
  return underTheLibraryRoot ? `${areaRoot}${libraryFolder.slice(root.length)}` : libraryFolder;
}

export const ladderRootOf = (library: Pick<Doc<'libraries'>, 'rootPath' | 'kind'>): string => twinIn('ladder', library, library.rootPath.replace(/\/+$/, ''));
