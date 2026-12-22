import { defineMigration } from './_generated';

const FEWEST_PARTS_OF_A_NUMBERED_LINK = 2;

export default defineMigration({
  table: 'fileUnits',
  batchSize: 100,
  migrateOne: async (ctx, { fileId, part: ownPart, partCount }) => {
    if (fileId === undefined || ownPart === undefined || partCount !== undefined) return undefined;
    const links = await ctx.db
      .query('fileUnits')
      .withIndex('by_file', (q) => q.eq('fileId', fileId))
      .collect();
    return { partCount: Math.max(FEWEST_PARTS_OF_A_NUMBERED_LINK, ...links.flatMap(({ part }) => part ?? [])) };
  },
});
