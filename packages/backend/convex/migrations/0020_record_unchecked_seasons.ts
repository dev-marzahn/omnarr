import { defineMigration } from './_generated';

export default defineMigration({
  table: 'fileVersions',
  batchSize: 100,
  migrateOne: async (ctx, { kind, unitId }) => {
    if (kind !== 'primary' || !unitId) return undefined;
    const unit = await ctx.db.get(unitId);
    if (!unit) return undefined;
    const { workId, tmdbSeason: season } = unit;
    const recorded = await ctx.db
      .query('uncheckedSeasons')
      .withIndex('by_work_season', (q) => q.eq('workId', workId).eq('season', season))
      .first();
    if (!recorded) await ctx.db.insert('uncheckedSeasons', { workId, season });
    return undefined;
  },
});
