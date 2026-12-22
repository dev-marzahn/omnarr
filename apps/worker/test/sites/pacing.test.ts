import { definitionIntervalMs, type LeasedJob } from '@omnarr/contracts';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import type { SitesBackend } from '../../src/convex.ts';
import { indexerHandler } from '../../src/jobs/indexer.ts';
import { loadDefinition } from '../../src/sites/definition.ts';
import { CookieJar, siteRequest } from '../../src/sites/http.ts';
import { type ReserveSlot, SitePacing } from '../../src/sites/pacing.ts';
import { LANTERN_PAGE, LANTERN_YML, variant } from './fixtures.ts';

const immediateSlot: ReserveSlot = async () => ({ waitMs: 0 });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SitePacing', () => {
  test('rechecks a monotonic deadline when a wake-up finishes early', async () => {
    let now = 1000;
    let firstWake = true;
    const pacing = new SitePacing(100, {
      now: () => now,
      sleep: async (ms, signal) => {
        signal.throwIfAborted();
        now += firstWake ? Math.max(0, ms - 5) : ms;
        firstWake = false;
      },
    });
    const signal = new AbortController().signal;
    const pace = pacing.forJob(immediateSlot, signal)('ix1', 0);

    let firstEndedAt = 0;
    await pace(async () => {
      firstEndedAt = now;
      return 'first';
    });
    let secondSentAt = 0;
    await pace(async () => {
      secondSentAt = now;
      return 'second';
    });

    expect(secondSentAt - firstEndedAt).toBeGreaterThanOrEqual(100);
  });

  test('an unqueued request with zero wait schedules no timers, and still observes an aborted signal', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const pacing = new SitePacing(1000);
    await pacing.forJob(immediateSlot, new AbortController().signal)('ix1', 0)(async () => 'ok');
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    const aborted = new AbortController();
    aborted.abort(new Error('stopped'));
    await expect(pacing.forJob(immediateSlot, aborted.signal)('ix2', 0)(async () => 'never')).rejects.toThrow('stopped');
  });

  test('cancelling a queued request rejects immediately while preserving the predecessor barrier for the next request', async () => {
    vi.useFakeTimers();
    const pacing = new SitePacing(1000);
    const firstGate = Promise.withResolvers<void>();
    const cancelSecond = new AbortController();
    const events: string[] = [];

    const req1 = pacing.forJob(immediateSlot, new AbortController().signal)('ix1', 0)(async () => {
      events.push('req1:start');
      await firstGate.promise;
      events.push('req1:end');
    });

    const req2 = pacing.forJob(immediateSlot, cancelSecond.signal)('ix1', 0)(async () => {
      events.push('req2:start');
    });

    const req3 = pacing.forJob(immediateSlot, new AbortController().signal)('ix1', 0)(async () => {
      events.push('req3:start');
    });

    await Promise.resolve();
    cancelSecond.abort(new Error('cancelled'));

    let req2RejectedWhileFirstInFlight = false;
    await req2.catch(() => {
      req2RejectedWhileFirstInFlight = !events.includes('req1:end');
    });
    expect(req2RejectedWhileFirstInFlight).toBe(true);
    expect(events).toEqual(['req1:start']);

    firstGate.resolve();
    await req1;
    await vi.advanceTimersByTimeAsync(999);
    expect(events).toEqual(['req1:start', 'req1:end']);
    await vi.advanceTimersByTimeAsync(1);
    await req3;
    expect(events).toEqual(['req1:start', 'req1:end', 'req3:start']);
  });

  test('draft pacing spaces its own requests without pacing against the shared pacer', async () => {
    let now = 0;
    const pacing = new SitePacing(1000, {
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });
    const signal = new AbortController().signal;
    const draftPace = pacing.forDraft(signal)('ix1', 0);
    const sharedPace = pacing.forJob(immediateSlot, signal)('ix1', 0);

    let firstDraftAt = 0;
    let secondDraftAt = 0;
    let sharedAt = 0;
    await draftPace(async () => {
      firstDraftAt = now;
    });
    await sharedPace(async () => {
      sharedAt = now;
    });
    await draftPace(async () => {
      secondDraftAt = now;
    });

    expect(sharedAt).toBe(firstDraftAt);
    expect(secondDraftAt - firstDraftAt).toBeGreaterThanOrEqual(1000);

    const backend: SitesBackend = {
      reservePacing: async () => ({ waitMs: 0 }),
      siteConfig: async () => null,
      definitionFile: async () => ({ name: 'Lantern', sha256: 'sha-draft', yaml: LANTERN_YML }),
      upsertDefinitions: async () => undefined,
      finishDefinitionSync: async () => ({ supported: 0, unsupported: 0, pending: 0 }),
    };
    const handler = indexerHandler({
      backend,
      fetch: async () => new Response(LANTERN_PAGE, { status: 200 }),
      pacing,
      log: () => {},
    });
    const draftJob = (id: string): LeasedJob => ({
      jobId: id as LeasedJob['jobId'],
      class: 'indexer',
      leaseEpoch: 1,
      payload: { class: 'indexer', action: 'testDraft', draft: { definitionId: 'lanternsite', baseUrl: 'https://lantern.test/', settings: {} } },
    });

    const beforeDrafts = now;
    await handler(draftJob('draft-1'), { signal, progress: () => {} });
    await handler(draftJob('draft-2'), { signal, progress: () => {} });
    expect(now).toBe(beforeDrafts);
  });
});

describe('siteRequest pacing boundaries', () => {
  const LANTERN_HTTP = { siteHosts: new Set(['lantern.test']), secrets: [], userAgent: 'lantern-test', encoding: 'UTF-8', timeoutMs: 1000 };

  test('a rejected reservation propagates without sending an HTTP request', async () => {
    const pacing = new SitePacing(0);
    const signal = new AbortController().signal;
    const boom = new Error('convex unavailable');
    let fetched = 0;

    await expect(
      siteRequest(
        { url: 'https://lantern.test/latest', method: 'GET' },
        {
          fetch: async () => {
            fetched++;
            return new Response('ok');
          },
          pace: pacing.forJob(async () => {
            throw boom;
          }, signal)('ix1', 0),
          jar: new CookieJar(),
          ...LANTERN_HTTP,
        },
      ),
    ).rejects.toBe(boom);
    expect(fetched).toBe(0);
  });

  test('a queued request reads cookies stored by the preceding request after waiting', async () => {
    const pacing = new SitePacing(0);
    const jar = new CookieJar();
    const signal = new AbortController().signal;
    const firstGate = Promise.withResolvers<void>();
    const seenCookies: (string | undefined)[] = [];
    let calls = 0;

    const fetch = async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      seenCookies.push(headers.cookie);
      if (++calls === 1) {
        await firstGate.promise;
        return new Response('one', { status: 200, headers: { 'set-cookie': 'sid=fresh; Path=/' } });
      }
      return new Response('two', { status: 200 });
    };

    const req1 = siteRequest(
      { url: 'https://lantern.test/one', method: 'GET' },
      { fetch, pace: pacing.forJob(immediateSlot, signal)('ix1', 0), jar, ...LANTERN_HTTP },
    );
    const req2 = siteRequest(
      { url: 'https://lantern.test/two', method: 'GET' },
      { fetch, pace: pacing.forJob(immediateSlot, signal)('ix1', 0), jar, ...LANTERN_HTTP },
    );

    firstGate.resolve();
    await Promise.all([req1, req2]);
    expect(seenCookies).toEqual([undefined, 'sid=fresh']);
  });

  test('a non-numeric requestDelay in YAML falls back to the local minimum interval', () => {
    const yml = variant(LANTERN_YML, 'requestDelay: 3', 'requestDelay: invalid');
    const loaded = loadDefinition(yml);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.definition.requestDelay).toBeUndefined();
    expect(definitionIntervalMs(loaded.definition.requestDelay, 2000)).toBe(2000);
  });
});
