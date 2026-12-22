import { DEFAULT_LIMITS, type JobPayload, PROTOCOL_VERSION } from '@omnarr/contracts';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { capabilities, setup, storageSpace, worker, type Backend } from './setup';

let t: Backend;
let sessionId: Id<'workerSessions'>;

beforeEach(async () => {
  vi.useFakeTimers();
  t = setup();
  const response = await t.mutation(api.jobs.worker.connect, { ...worker, workerId: 'w1', capabilities });
  if (!response.accepted) throw new Error('not accepted');
  sessionId = response.sessionId;
});

afterEach(() => {
  vi.useRealTimers();
});

const cleanStaging = (path = '/data/staging/x'): JobPayload => ({ class: 'maintenance', action: 'cleanStaging', paths: [path] });

const enqueue = (key = 'cleanStaging:x', payload = cleanStaging()) => t.mutation(internal.jobs.queue.enqueue, { payload, idempotencyKey: key });

const claim = (max = 1) => t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'maintenance', max });

/**
 * Functions under convex-test read the real clock, not Vitest's fake one, so
 * a timestamp is checked to the second, and the past is set directly.
 */
const about = (ms: number) => expect.toSatisfy((actual: number) => Math.abs(actual - ms) < 1000);
const expireLeases = () =>
  t.run(async (ctx) => {
    for (const j of await ctx.db.query('jobs').collect()) if (j.leaseExpiresAt) await ctx.db.patch(j._id, { leaseExpiresAt: Date.now() - 1 });
  });

/** The job, with cleared optional fields present as `undefined` so `toMatchObject` can assert them. */
const job = async (jobId: Id<'jobs'>) => {
  const doc = await t.run((ctx) => ctx.db.get(jobId));
  return doc && { payload: undefined, leaseOwner: undefined, leaseExpiresAt: undefined, availableAt: undefined, ...doc };
};

describe('enqueue', () => {
  test('dedupes on the idempotency key', async () => {
    const first = await enqueue();
    const second = await enqueue();
    expect(second).toBe(first);
    expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toHaveLength(1);
  });
});

describe('queue', () => {
  test('counts claimable jobs per class', async () => {
    await enqueue('a', cleanStaging('/a'));
    await enqueue('b', cleanStaging('/b'));
    const counts = await t.query(api.jobs.queue.queue, { ...worker, classes: ['maintenance', 'import'] });
    expect(counts).toEqual([
      { class: 'maintenance', count: 2 },
      { class: 'import', count: 0 },
    ]);
  });
});

describe('claim', () => {
  test('leases up to max jobs, oldest first, and raises the lease epoch', async () => {
    const a = await enqueue('a', cleanStaging('/a'));
    await enqueue('b', cleanStaging('/b'));
    const leased = await claim(1);
    expect(leased).toEqual([{ jobId: a, class: 'maintenance', leaseEpoch: 1, payload: cleanStaging('/a') }]);
    expect(await job(a)).toMatchObject({ status: 'leased', leaseOwner: sessionId, leaseExpiresAt: about(Date.now() + DEFAULT_LIMITS.leaseMs) });
  });

  test('a leased job is not claimed again', async () => {
    await enqueue();
    expect(await claim(5)).toHaveLength(1);
    expect(await claim(5)).toHaveLength(0);
  });

  describe('priority', () => {
    const prioritized = (key: string, priority?: number) =>
      t.mutation(internal.jobs.queue.enqueue, { payload: cleanStaging(`/${key}`), idempotencyKey: key, ...(priority === undefined ? {} : { priority }) });

    test('claims lowest priority first, oldest first within a priority, treating absent and 0 identically', async () => {
      let run = 0;
      await fc.assert(
        fc.asyncProperty(fc.array(fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }), { minLength: 1, maxLength: 6 }), async (priorities) => {
          const prefix = `p${++run}`;
          const enqueued: { id: Id<'jobs'>; effective: number; order: number; given: number | undefined }[] = [];
          for (const [order, priority] of priorities.entries()) {
            const id = await prioritized(`${prefix}-${order}`, priority);
            enqueued.push({ id, effective: priority ?? 0, order, given: priority });
          }
          for (const entry of enqueued) {
            expect((await job(entry.id))!.priority).toBe(entry.given && entry.given > 0 ? entry.given : undefined);
          }
          expect(await t.query(api.jobs.queue.queue, { ...worker, classes: ['maintenance'] })).toEqual([{ class: 'maintenance', count: enqueued.length }]);
          const claimed = await claim(enqueued.length);
          const expected = [...enqueued].sort((a, b) => a.effective - b.effective || a.order - b.order).map((entry) => entry.id);
          expect(claimed.map((leased) => leased.jobId)).toEqual(expected);
        }),
        { numRuns: 15, examples: [[[3, 2, undefined, 0, 2]], [[0, undefined]]] },
      );
    });
  });

  test('a rejected session claims nothing', async () => {
    await enqueue();
    await t.mutation(api.jobs.worker.connect, { ...worker, protocolVersion: 0, workerId: 'old', capabilities });
    const rejected = await t.run(async (ctx) => (await ctx.db.query('workerSessions').collect()).find((s) => !s.accepted)!._id);
    await expect(t.mutation(api.jobs.queue.claim, { ...worker, sessionId: rejected, class: 'maintenance', max: 1 })).rejects.toThrow(/sessionNotAccepted/);
  });
});

describe('fencing', () => {
  test('a stale lease epoch is rejected', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(api.jobs.queue.release, { ...worker, jobId, leaseEpoch: 1 });
    await claim(); // epoch 2
    const stale = { ...worker, jobId, leaseEpoch: 1 };
    await expect(t.mutation(api.jobs.queue.progress, { ...stale, fraction: 0.5 })).rejects.toThrow(/staleLease/);
    await expect(t.mutation(api.jobs.queue.complete, { ...stale, result: { class: 'maintenance', action: 'cleanStaging', removedPaths: [] } })).rejects.toThrow(
      /staleLease/,
    );
    await expect(t.mutation(api.jobs.queue.fail, { ...stale, failureCode: 'clientUnreachable', detail: 'x' })).rejects.toThrow(/staleLease/);
    await expect(t.mutation(api.jobs.queue.release, stale)).rejects.toThrow(/staleLease/);
  });
});

describe('progress and complete', () => {
  test('progress is stored apart from the job, and removed when it completes', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(api.jobs.queue.progress, { ...worker, jobId, leaseEpoch: 1, fraction: 0.4, detail: 'removing' });
    expect(await t.run((ctx) => ctx.db.query('jobProgress').collect())).toMatchObject([{ jobId, fraction: 0.4, detail: 'removing' }]);

    await t.mutation(api.jobs.queue.complete, {
      ...worker,
      jobId,
      leaseEpoch: 1,
      result: { class: 'maintenance', action: 'cleanStaging', removedPaths: ['/x'] },
    });
    expect(await job(jobId)).toMatchObject({ status: 'done', payload: undefined });
    expect(await t.run((ctx) => ctx.db.query('jobProgress').collect())).toEqual([]);
  });

  test('a result for another class or action is rejected', async () => {
    const jobId = await enqueue();
    await claim();
    await expect(
      t.mutation(api.jobs.queue.complete, { ...worker, jobId, leaseEpoch: 1, result: { class: 'download.submit', clientRef: 'x' } }),
    ).rejects.toThrow(/invalidResult/);
    await expect(
      t.mutation(api.jobs.queue.complete, { ...worker, jobId, leaseEpoch: 1, result: { class: 'maintenance', action: 'testUsenetServer', outcome: 'ok' } }),
    ).rejects.toThrow(/invalidResult/);
  });
});

describe('release', () => {
  test('returns the job to the queue without counting an attempt', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(api.jobs.queue.release, { ...worker, jobId, leaseEpoch: 1 });
    expect(await job(jobId)).toMatchObject({ status: 'queued', attempt: 0, leaseOwner: undefined, leaseExpiresAt: undefined });
  });
});

describe('fail', () => {
  test('a retryable code backs off, counts one attempt, and wakes the job', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: 1, failureCode: 'clientUnreachable', detail: 'nzbget: /jsonrpc refused' });
    const waiting = await job(jobId);
    expect(waiting).toMatchObject({ status: 'waiting', attempt: 1, failureCode: 'clientUnreachable', lastError: 'nzbget: /jsonrpc refused' });
    expect(waiting!.availableAt).toBeGreaterThan(Date.now());

    vi.advanceTimersByTime(DEFAULT_LIMITS.backoffCapMs);
    await t.finishInProgressScheduledFunctions();
    expect(await job(jobId)).toMatchObject({ status: 'queued', availableAt: undefined });
  });

  test("the e2e's OMNARR_TEST_LIMITS lowers the backoff (backoffBaseMs)", async () => {
    vi.stubEnv('OMNARR_TEST_LIMITS', '{"backoffBaseMs":1000}');
    try {
      const jobId = await enqueue();
      await claim();
      await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: 1, failureCode: 'clientUnreachable', detail: 'x' });
      // The first backoff is the base, ±20 %.
      expect((await job(jobId))!.availableAt! - Date.now()).toBeLessThanOrEqual(1200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('past maxAttempts the job fails terminally and drops its payload', async () => {
    const jobId = await enqueue();
    for (let epoch = 1; epoch <= DEFAULT_LIMITS.maxAttempts.maintenance; epoch++) {
      await t.mutation(internal.jobs.queue.wake, { jobId });
      await claim();
      await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: epoch, failureCode: 'clientUnreachable', detail: 'x' });
    }
    expect(await job(jobId)).toMatchObject({ status: 'failed', attempt: DEFAULT_LIMITS.maxAttempts.maintenance, payload: undefined });
  });

  test('a bad-release code fails at once', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: 1, failureCode: 'missingArticles', detail: 'x' });
    expect(await job(jobId)).toMatchObject({ status: 'failed', failureCode: 'missingArticles', payload: undefined });
  });

  test('a markers job its worker cannot run fails at once, without an Issue', async () => {
    const onDisk = { path: '/data/library/series/Show/S01E01.mkv', inode: '2049:1' };
    const fileId = await t.run((ctx) => ctx.db.insert('files', { ...onDisk, sizeBytes: 1, origin: 'download', role: 'source' }));
    const payload: JobPayload = { class: 'markers', workKind: 'series', files: [{ fileId, ...onDisk, needsMarkers: true }] };
    const jobId = await enqueue('markers:s1', payload);
    const leased = await t.mutation(api.jobs.queue.claim, { ...worker, sessionId, class: 'markers', max: 1 });
    expect(leased).toEqual([{ jobId, class: 'markers', leaseEpoch: 1, payload }]);
    await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: 1, failureCode: 'pipelineError', detail: 'x' });
    expect(await job(jobId)).toMatchObject({ status: 'failed', payload: undefined });
    expect(await t.run((ctx) => ctx.db.query('issues').collect())).toEqual([]);
  });

  test('diskFull waits 30 minutes without counting an attempt, behind one system Issue', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: 1, failureCode: 'diskFull', detail: 'needs 4 GB, 1 GB free' });
    expect(await job(jobId)).toMatchObject({ status: 'waiting', attempt: 0, availableAt: about(Date.now() + DEFAULT_LIMITS.diskFullRetryMs) });
    const issues = await t.run((ctx) => ctx.db.query('issues').collect());
    expect(issues).toMatchObject([{ scope: 'system', failureCode: 'diskFull', state: 'open', detail: 'needs 4 GB, 1 GB free' }]);
  });

  test('stores the artifact the worker uploaded for the failure', async () => {
    const jobId = await enqueue();
    await claim();
    const artifactStorageId = await t.run((ctx) => ctx.storage.store(new Blob(['ffmpeg exited with 1'])));
    await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: 1, failureCode: 'missingArticles', detail: 'x', artifactStorageId });
    expect(await job(jobId)).toMatchObject({ status: 'failed', artifactStorageId });
  });

  test('cancelled ends the job as cancelled', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(api.jobs.queue.fail, { ...worker, jobId, leaseEpoch: 1, failureCode: 'cancelled', detail: 'cancelled by the user' });
    expect(await job(jobId)).toMatchObject({ status: 'cancelled', payload: undefined });
  });
});

describe('heartbeat and leases', () => {
  test('renews the session’s leases and returns the jobs to cancel', async () => {
    const jobId = await enqueue();
    await claim();
    await t.run((ctx) => ctx.db.patch(jobId, { cancelRequested: true }));
    await expireLeases();
    const response = await t.mutation(api.jobs.worker.heartbeat, { ...worker, sessionId, storage: storageSpace() });
    expect(response).toEqual({ cancelJobIds: [jobId], leaseExpiresAt: about(Date.now() + DEFAULT_LIMITS.leaseMs) });
    expect((await job(jobId))!.leaseExpiresAt).toBe(response.leaseExpiresAt);
  });

  test("the e2e's OMNARR_TEST_LIMITS lowers the lease (leaseMs), at the claim and at each beat", async () => {
    vi.stubEnv('OMNARR_TEST_LIMITS', '{"leaseMs":15000}');
    try {
      const jobId = await enqueue();
      await claim();
      expect((await job(jobId))!.leaseExpiresAt).toEqual(about(Date.now() + 15_000));
      const response = await t.mutation(api.jobs.worker.heartbeat, { ...worker, sessionId, storage: storageSpace() });
      expect(response.leaseExpiresAt).toEqual(about(Date.now() + 15_000));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('supervise', () => {
  test('an expired lease returns the job to the queue and counts one attempt', async () => {
    const jobId = await enqueue();
    await claim();
    await expireLeases();
    await t.mutation(internal.jobs.queue.supervise, {});
    expect(await job(jobId)).toMatchObject({ status: 'queued', attempt: 1, leaseOwner: undefined });
  });

  test('an expired lease past maxAttempts fails the job with leaseExpired', async () => {
    const jobId = await enqueue();
    await t.run((ctx) => ctx.db.patch(jobId, { attempt: DEFAULT_LIMITS.maxAttempts.maintenance - 1 }));
    await claim();
    await expireLeases();
    await t.mutation(internal.jobs.queue.supervise, {});
    expect(await job(jobId)).toMatchObject({ status: 'failed', failureCode: 'leaseExpired', payload: undefined });
  });

  test('a live lease is left alone', async () => {
    const jobId = await enqueue();
    await claim();
    await t.mutation(internal.jobs.queue.supervise, {});
    expect(await job(jobId)).toMatchObject({ status: 'leased' });
  });

  test('raises workerOffline when no worker was seen for 60 s, and resolves it when one is', async () => {
    const offline = async () => (await t.run((ctx) => ctx.db.query('issues').collect())).filter((i) => i.failureCode === 'workerOffline' && i.state === 'open');
    await t.mutation(internal.jobs.queue.supervise, {});
    expect(await offline()).toHaveLength(0);

    await t.run((ctx) => ctx.db.patch(sessionId, { lastSeenAt: Date.now() - DEFAULT_LIMITS.livenessMs - 1 }));
    await t.mutation(internal.jobs.queue.supervise, {});
    expect(await offline()).toHaveLength(1);

    await t.mutation(api.jobs.worker.heartbeat, { ...worker, sessionId, storage: storageSpace() });
    await t.mutation(internal.jobs.queue.supervise, {});
    expect(await offline()).toHaveLength(0);
  });

  test('raises no workerOffline while protocolMismatch is open, so one banner shows', async () => {
    await t.run((ctx) => ctx.db.patch(sessionId, { lastSeenAt: Date.now() - DEFAULT_LIMITS.livenessMs - 1 }));
    await t.mutation(api.jobs.worker.connect, { ...worker, protocolVersion: PROTOCOL_VERSION + 1, workerId: 'old', capabilities });
    await t.mutation(internal.jobs.queue.supervise, {});
    const open = (await t.run((ctx) => ctx.db.query('issues').collect())).filter((i) => i.state === 'open').map((i) => i.failureCode);
    expect(open).toEqual(['protocolMismatch']);
  });
});
