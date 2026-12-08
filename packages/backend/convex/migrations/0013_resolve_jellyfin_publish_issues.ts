import { defineMigration } from './_generated';

export default defineMigration({
  table: 'issues',
  batchSize: 100,
  migrateOne: (_ctx, issue) => {
    if (issue.state !== 'open') return undefined;
    if (issue.failureCode !== 'jellyfinMisread' && issue.failureCode !== 'jellyfinUnavailable') return undefined;
    return {
      state: 'resolved' as const,
      resolvedAt: Date.now(),
      detail: issue.detail ? `${issue.detail} — Jellyfin was removed` : 'Jellyfin was removed',
    };
  },
});
