import { playsNow } from '@omnarr/contracts';

import { unitSnapshot } from '../lib/derivedState';
import { defineMigration } from './_generated';

export default defineMigration({
  table: 'units',
  migrateOne: async (ctx, { _id }) => {
    const unit = await ctx.db.get(_id);
    const oldestVersion = await ctx.db
      .query('fileVersions')
      .withIndex('by_unit', (q) => q.eq('unitId', _id))
      .first();
    if (!unit || !oldestVersion) return undefined;
    if (unit.firstPlayableAt === undefined && !playsNow(await unitSnapshot(ctx, unit, Date.now()))) return undefined;
    const firstPlayableAt = Math.min(unit.firstPlayableAt ?? Infinity, oldestVersion._creationTime);
    return firstPlayableAt === unit.firstPlayableAt ? undefined : { firstPlayableAt };
  },
});
