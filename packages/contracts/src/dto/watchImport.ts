import { zid } from 'convex-helpers/server/zod4';
import { z } from 'zod';

import { ViewerDto } from './viewers.ts';

export const WATCH_IMPORT_BATCH_SIZE = 100;
export const WATCH_IMPORT_COMMIT_BATCH = 100;
export const WATCH_IMPORT_UNMATCHED_CAP = 500;

export const JellyfinUserSummary = z
  .object({
    id: z.string(),
    username: z.string(),
    isAdmin: z.boolean(),
    resumeCount: z.number().int().nonnegative(),
    watchedCount: z.number().int().nonnegative(),
  })
  .strict();
export type JellyfinUserSummary = z.infer<typeof JellyfinUserSummary>;

export const WatchImportSource = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unknown') }).strict(),
  z.object({ status: z.literal('noData') }).strict(),
  z.object({ status: z.literal('unreadable'), reason: z.string(), checkedAt: z.number() }).strict(),
  z
    .object({
      status: z.literal('ready'),
      lastModifiedAt: z.number(),
      checkedAt: z.number(),
      users: z.array(JellyfinUserSummary),
    })
    .strict(),
]);
export type WatchImportSource = z.infer<typeof WatchImportSource>;

export const WatchImportUnmatchedReason = z.enum(['notInLibrary', 'titleDeleted', 'unidentified', 'episodeNotInOmnarr', 'noFile']);
export type WatchImportUnmatchedReason = z.infer<typeof WatchImportUnmatchedReason>;

export const WatchImportUnmatchedItem = z
  .object({
    jellyfinUserId: z.string(),
    jellyfinUsername: z.string(),
    viewerId: z.string(),
    title: z.string(),
    kind: z.enum(['movie', 'episode']),
    season: z.number().int().optional(),
    episode: z.number().int().optional(),
    reason: WatchImportUnmatchedReason,
  })
  .strict();
export type WatchImportUnmatchedItem = z.infer<typeof WatchImportUnmatchedItem>;

export const WatchImportViewerResult = z
  .object({
    viewerId: z.string(),
    resumeImported: z.number().int().nonnegative(),
    watchedImported: z.number().int().nonnegative(),
    keptOmnarr: z.number().int().nonnegative(),
  })
  .strict();
export type WatchImportViewerResult = z.infer<typeof WatchImportViewerResult>;

export const WatchImportRunState = z.enum(['running', 'done', 'failed']);
export type WatchImportRunState = z.infer<typeof WatchImportRunState>;

export const WatchImportRun = z
  .object({
    jobId: zid('jobs'),
    state: WatchImportRunState,
    startedAt: z.number(),
    finishedAt: z.number().optional(),
    processed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    viewers: z.array(WatchImportViewerResult),
    unmatched: z.array(WatchImportUnmatchedItem),
    unmatchedTotal: z.number().int().nonnegative(),
    error: z.string().optional(),
  })
  .strict();
export type WatchImportRun = z.infer<typeof WatchImportRun>;

export const WatchImportUserRow = JellyfinUserSummary.extend({
  suggestedViewerId: z.string().nullable(),
  mappedViewerId: z.string().nullable(),
  usingSuggestion: z.boolean(),
}).strict();
export type WatchImportUserRow = z.infer<typeof WatchImportUserRow>;

export const WatchImportUsersResponse = z
  .object({
    available: z.boolean(),
    source: WatchImportSource,
    users: z.array(WatchImportUserRow),
    viewers: z.array(ViewerDto),
  })
  .strict();
export type WatchImportUsersResponse = z.infer<typeof WatchImportUsersResponse>;

export const WatchImportStatusResponse = z
  .object({
    available: z.boolean(),
    dismissed: z.boolean(),
    source: WatchImportSource,
    run: WatchImportRun.nullable(),
  })
  .strict();
export type WatchImportStatusResponse = z.infer<typeof WatchImportStatusResponse>;

export const WatchImportMapping = z.record(z.string(), z.string().nullable());
export type WatchImportMapping = z.infer<typeof WatchImportMapping>;

export const WatchImportMappingRequest = z.object({ mapping: WatchImportMapping }).strict();
export type WatchImportMappingRequest = z.infer<typeof WatchImportMappingRequest>;

export const WatchImportStagedEntry = z
  .object({
    jobId: zid('jobs'),
    viewerId: z.string(),
    unitId: zid('units'),
    jellyfinUserId: z.string(),
    jellyfinUsername: z.string(),
    kind: z.enum(['movie', 'episode']),
    title: z.string(),
    season: z.number().int().optional(),
    episode: z.number().int().optional(),
    positionSeconds: z.number().nonnegative(),
    watched: z.boolean(),
    lastPlayedAt: z.number().nullable(),
  })
  .strict();
export type WatchImportStagedEntry = z.infer<typeof WatchImportStagedEntry>;

export const WatchImportStartError = z.enum(['dismissed', 'alreadyRunning', 'sourceUnavailable', 'noUsersMapped']);
export type WatchImportStartError = z.infer<typeof WatchImportStartError>;

export const WatchImportStartResult = z.union([z.object({ jobId: zid('jobs') }).strict(), z.object({ error: WatchImportStartError }).strict()]);
export type WatchImportStartResult = z.infer<typeof WatchImportStartResult>;

export const WatchImportDismissResult = z.union([z.object({ ok: z.literal(true) }).strict(), z.object({ error: z.literal('running') }).strict()]);
export type WatchImportDismissResult = z.infer<typeof WatchImportDismissResult>;

export const WatchImportBatchItem = z
  .object({
    viewerId: z.string(),
    jellyfinUserId: z.string(),
    jellyfinUsername: z.string(),
    kind: z.enum(['movie', 'episode']),
    title: z.string(),
    season: z.number().int().optional(),
    episode: z.number().int().optional(),
    path: z.string().optional(),
    fileExists: z.boolean(),
    tmdbId: z.string().optional(),
    tvdbId: z.string().optional(),
    imdbId: z.string().optional(),
    positionSeconds: z.number().nonnegative(),
    watched: z.boolean(),
    lastPlayedAt: z.number().nullable(),
  })
  .strict();
export type WatchImportBatchItem = z.infer<typeof WatchImportBatchItem>;

export type JellyfinWatchCandidate = {
  lastPlayedAt: number | null;
  watched: boolean;
  positionSeconds: number;
};

export function compareJellyfinWatchCandidates(a: JellyfinWatchCandidate, b: JellyfinWatchCandidate): number {
  const dateDiff = (a.lastPlayedAt ?? 0) - (b.lastPlayedAt ?? 0);
  if (dateDiff !== 0) return dateDiff;
  if (a.watched !== b.watched) return a.watched ? 1 : -1;
  return a.positionSeconds - b.positionSeconds;
}

export function pickNewerJellyfinCandidate<T extends JellyfinWatchCandidate>(a: T, b: T): T {
  return compareJellyfinWatchCandidates(b, a) > 0 ? b : a;
}

export function shouldReplaceOmnarrWatch(importedLastPlayedAt: number | null, existingUpdatedAt: number | null): boolean {
  if (existingUpdatedAt === null) return true;
  return (importedLastPlayedAt ?? 0) > existingUpdatedAt;
}

export function suggestViewerForJellyfinUser(
  jellyfinUser: Pick<JellyfinUserSummary, 'username' | 'isAdmin'>,
  viewers: Pick<ViewerDto, 'id' | 'username' | 'role'>[],
): string | null {
  if (jellyfinUser.isAdmin) {
    const admin = viewers.find((viewer) => viewer.role === 'admin');
    if (admin) return admin.id;
  }
  const normalized = jellyfinUser.username.trim().toLowerCase();
  if (!normalized) return null;
  const match = viewers.find((viewer) => viewer.username.trim().toLowerCase() === normalized);
  return match?.id ?? null;
}
