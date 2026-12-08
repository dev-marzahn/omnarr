import { defineMigration } from './_generated';

const JELLYFIN_CODES = new Set(['jellyfinSetupNeeded', 'jellyfinPasswordNotPushed']);

export default defineMigration({
  table: 'issues',
  batchSize: 100,
  migrateOne: (_ctx, issue) => {
    if (issue.state !== 'open' || !issue.failureCode || !JELLYFIN_CODES.has(issue.failureCode)) return undefined;
    return {
      state: 'resolved' as const,
      resolvedAt: Date.now(),
      detail: issue.detail ? `${issue.detail} — Jellyfin was removed` : 'Jellyfin was removed',
    };
  },
});
