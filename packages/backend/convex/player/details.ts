import type { TitleDetails } from '@omnarr/contracts';

import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { IMAGE_SIZE, storedUrl } from '../metadata/images';
import { workMetadataOf } from '../metadata/write';

const NOT_YET_SYNCED: TitleDetails = { genres: [], cast: [], crew: [] };

const GENRES_SHOWN = 3;

export async function titleDetails(ctx: QueryCtx, workId: Id<'works'>): Promise<TitleDetails> {
  const details = (await workMetadataOf(ctx, workId))?.details;
  if (!details) return NOT_YET_SYNCED;
  const cast = await Promise.all(
    details.cast.map(async ({ profilePath, ...member }) => {
      const photoUrl = await storedUrl(ctx, profilePath, IMAGE_SIZE.profile);
      return { ...member, ...(photoUrl ? { photoUrl } : {}) };
    }),
  );
  return { ...details, genres: details.genres.slice(0, GENRES_SHOWN), cast };
}
