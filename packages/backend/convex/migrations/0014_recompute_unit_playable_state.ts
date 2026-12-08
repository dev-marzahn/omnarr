import { recomputeUnits } from '../lib/derivedState';
import { defineMigration } from './_generated';

export default defineMigration({
  table: 'units',
  batchSize: 50,
  migrateOne: async (ctx, { _id }) => {
    await recomputeUnits(ctx, [_id]);
    return undefined;
  },
});
