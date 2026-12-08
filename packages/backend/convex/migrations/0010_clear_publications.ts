import { isPlayableFile } from '../library/primary';
import { isHeld, promoteToPrimary } from '../pipeline/preparation';
import { defineMigration } from './_generated';

export default defineMigration({
  table: 'publications',
  batchSize: 100,
  migrateOne: async (ctx, publication) => {
    if (publication.fileVersionId) {
      const version = await ctx.db.get(publication.fileVersionId);
      if (version?.kind === 'staged') {
        const file = await ctx.db.get(version.fileId);
        if (file && isPlayableFile(file) && !isHeld(file.path)) {
          await ctx.db.patch(version._id, { kind: 'primary' });
          await promoteToPrimary(ctx, version.fileId, [version.unitId], { retireOld: true, rungReason: 'import' });
        }
      }
    }
    await ctx.db.delete(publication._id);
  },
});
