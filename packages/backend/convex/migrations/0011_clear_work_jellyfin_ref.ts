import { defineMigration } from './_generated';

export default defineMigration({
  table: 'works',
  batchSize: 100,
  migrateOne: (_ctx, work) => (work.jellyfinItemRef === undefined ? undefined : { jellyfinItemRef: undefined }),
});
