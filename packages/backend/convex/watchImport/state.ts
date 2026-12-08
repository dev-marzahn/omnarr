import {
  suggestViewerForJellyfinUser,
  type ViewerDto,
  type WatchImportDismissResult,
  type WatchImportMapping,
  type WatchImportResult,
  type WatchImportStartResult,
  type WatchImportStatusResponse,
  type WatchImportUserRow,
  type WatchImportUsersResponse,
} from '@omnarr/contracts';

import type { Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { enqueueJob } from '../jobs/queue';
import { listAccounts } from '../viewers/accounts';
import { clearStagedPage, commitStagedPage } from './apply';
import { ensureWatchImportRow, isWatchImportAvailable, UNKNOWN_SOURCE, watchImportRow } from './store';

function adminFirst(viewers: ViewerDto[]): ViewerDto[] {
  return [...viewers].sort((a, b) => {
    if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
}

export async function buildUsersView(ctx: QueryCtx): Promise<WatchImportUsersResponse> {
  const row = await watchImportRow(ctx);
  const viewers = adminFirst(await listAccounts(ctx));
  const viewerIds = new Set(viewers.map((viewer) => viewer.id));
  const source = row?.source ?? UNKNOWN_SOURCE;
  const available = isWatchImportAvailable(row);
  if (!available || source.status !== 'ready') {
    return { available, source, users: [], viewers };
  }
  const saved = row?.mapping ?? {};
  const users: WatchImportUserRow[] = source.users.map((user) => {
    const suggestedViewerId = suggestViewerForJellyfinUser(user, viewers);
    const hasSaved = Object.hasOwn(saved, user.id);
    const chosen = hasSaved ? (saved[user.id] ?? null) : suggestedViewerId;
    const mappedViewerId = chosen !== null && viewerIds.has(chosen) ? chosen : null;
    return {
      ...user,
      suggestedViewerId,
      mappedViewerId,
      usingSuggestion: !hasSaved && suggestedViewerId !== null,
    };
  });
  return { available, source, users, viewers };
}

export async function buildStatusView(ctx: QueryCtx): Promise<WatchImportStatusResponse> {
  const row = await watchImportRow(ctx);
  return {
    available: isWatchImportAvailable(row),
    dismissed: row?.dismissedAt !== undefined,
    source: row?.source ?? UNKNOWN_SOURCE,
    run: row?.run ?? null,
  };
}

async function sanitizeMapping(ctx: QueryCtx, mapping: WatchImportMapping): Promise<Record<string, string | null>> {
  const viewers = await listAccounts(ctx);
  const viewerIds = new Set(viewers.map((viewer) => viewer.id));
  const next: Record<string, string | null> = {};
  for (const [jellyfinUserId, viewerId] of Object.entries(mapping)) {
    next[jellyfinUserId] = viewerId !== null && viewerIds.has(viewerId) ? viewerId : null;
  }
  return next;
}

export async function saveWatchImportMapping(ctx: MutationCtx, mapping: WatchImportMapping): Promise<void> {
  const row = await ensureWatchImportRow(ctx);
  if (row.dismissedAt !== undefined) return;
  const sanitized = await sanitizeMapping(ctx, mapping);
  await ctx.db.patch(row._id, { mapping: { ...row.mapping, ...sanitized } });
}

async function hasLiveWatchImportJob(ctx: QueryCtx): Promise<boolean> {
  for (const status of ['queued', 'leased'] as const) {
    const existing = await ctx.db
      .query('jobs')
      .withIndex('by_status_class_priority', (q) => q.eq('status', status).eq('class', 'watchImport'))
      .take(1);
    if (existing.length > 0) return true;
  }
  return false;
}

export async function enqueueInspect(ctx: MutationCtx): Promise<void> {
  const row = await watchImportRow(ctx);
  if (row?.dismissedAt !== undefined || row?.run?.state === 'running') return;
  if (await hasLiveWatchImportJob(ctx)) return;
  await enqueueJob(ctx, {
    payload: { class: 'watchImport', action: 'inspect' },
    idempotencyKey: `watchImport:inspect:${Date.now()}`,
  });
}

export async function startWatchImport(ctx: MutationCtx, mapping: WatchImportMapping): Promise<WatchImportStartResult> {
  const row = await ensureWatchImportRow(ctx);
  if (row.dismissedAt !== undefined) return { error: 'dismissed' };
  if (row.run?.state === 'running') return { error: 'alreadyRunning' };
  if (row.source.status !== 'ready') return { error: 'sourceUnavailable' };

  const sanitized = await sanitizeMapping(ctx, mapping);
  const mergedMapping = { ...row.mapping, ...sanitized };
  const activePairs: Record<string, string> = {};
  const targetViewerIds = new Set<string>();
  for (const user of row.source.users) {
    if (user.resumeCount === 0 && user.watchedCount === 0) continue;
    const viewerId = mergedMapping[user.id];
    if (viewerId) {
      activePairs[user.id] = viewerId;
      targetViewerIds.add(viewerId);
    }
  }
  if (Object.keys(activePairs).length === 0) return { error: 'noUsersMapped' };

  const startedAt = Date.now();
  const jobId = await enqueueJob(ctx, {
    payload: { class: 'watchImport', action: 'import', mapping: activePairs },
    idempotencyKey: `watchImport:import:${startedAt}`,
  });

  await ctx.db.patch(row._id, {
    mapping: mergedMapping,
    run: {
      jobId,
      state: 'running',
      startedAt,
      processed: 0,
      total: 0,
      viewers: [...targetViewerIds].map((viewerId) => ({
        viewerId,
        resumeImported: 0,
        watchedImported: 0,
        keptOmnarr: 0,
      })),
      unmatched: [],
      unmatchedTotal: 0,
    },
  });
  return { jobId };
}

export async function dismissWatchImport(ctx: MutationCtx): Promise<WatchImportDismissResult> {
  const row = await ensureWatchImportRow(ctx);
  if (row.run?.state === 'running') return { error: 'running' };
  await ctx.db.patch(row._id, {
    dismissedAt: Date.now(),
    source: { status: 'noData' },
    mapping: {},
    run: undefined,
  });
  return { ok: true };
}

export async function recordWatchImportResult(ctx: MutationCtx, jobId: Id<'jobs'>, payloadResult: WatchImportResult): Promise<void> {
  const row = await ensureWatchImportRow(ctx);
  if (row.dismissedAt !== undefined) return;
  const now = Date.now();

  if (payloadResult.action === 'inspect') {
    const { result } = payloadResult;
    if (result.outcome === 'noData') {
      await ctx.db.patch(row._id, { source: { status: 'noData' } });
    } else if (result.outcome === 'unreadable') {
      await ctx.db.patch(row._id, { source: { status: 'unreadable', reason: result.reason, checkedAt: now } });
    } else {
      await ctx.db.patch(row._id, {
        source: { status: 'ready', lastModifiedAt: result.lastModifiedAt, checkedAt: now, users: result.users },
      });
    }
    return;
  }

  if (row.run?.jobId !== jobId || row.run.state !== 'running') return;
  const { result } = payloadResult;
  if (result.outcome === 'done') {
    await commitStagedPage(ctx, jobId, result.total);
  } else if (result.outcome === 'noData') {
    await clearStagedPage(ctx, jobId);
    await ctx.db.patch(row._id, {
      source: { status: 'noData' },
      run: { ...row.run, state: 'failed', finishedAt: now, error: "Jellyfin's database was not found." },
    });
  } else {
    await clearStagedPage(ctx, jobId);
    await ctx.db.patch(row._id, {
      source: { status: 'unreadable', reason: result.reason, checkedAt: now },
      run: { ...row.run, state: 'failed', finishedAt: now, error: result.reason },
    });
  }
}

export async function recordWatchImportEnded(ctx: MutationCtx, jobId: Id<'jobs'>, detail: string | undefined): Promise<void> {
  const row = await watchImportRow(ctx);
  await clearStagedPage(ctx, jobId);
  if (!row || row.run?.jobId !== jobId || row.run.state !== 'running') return;
  await ctx.db.patch(row._id, {
    run: {
      ...row.run,
      state: 'failed',
      finishedAt: Date.now(),
      error: detail || 'The import stopped unexpectedly.',
    },
  });
}
