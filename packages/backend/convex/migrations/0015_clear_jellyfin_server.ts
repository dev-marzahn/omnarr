import { defineMigration } from './_generated';

export default defineMigration({
  table: 'jellyfinServer',
  batchSize: 100,
  migrateOne: async (ctx, row) => {
    await ctx.db.delete(row._id);
  },
});
