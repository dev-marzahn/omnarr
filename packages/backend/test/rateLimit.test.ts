// An indexer's daily total: usage per hour, the rule order for
// rateLimitedUntil, the shares and the RSS share.
import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { computeRateLimitedUntil, effectiveRssIntervalMinutes, shareLeft } from '../convex/indexers/rateLimit';
import { addCalls, errors24h, total24h } from '../convex/indexers/usage';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 17, 12, 30);
const hour = (hoursAgo: number) => Math.floor(NOW / HOUR) * HOUR - hoursAgo * HOUR;

describe('usage', () => {
  test('adds calls to the current hour and keeps only the last 24 hours', async () => {
    expect(
      total24h(
        [
          { hourStart: hour(30), requests: 5, errors: 0 },
          { hourStart: hour(2), requests: 3, errors: 1 },
        ],
        NOW,
      ),
    ).toBe(3);
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            hoursAgo: fc.integer({ min: 0, max: 40 }),
            requests: fc.integer({ min: 0, max: 20 }),
            errors: fc.integer({ min: 0, max: 5 }),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        (entries) => {
          let usage: { hourStart: number; requests: number; errors: number }[] = [];
          const sorted = [...entries].sort((a, b) => b.hoursAgo - a.hoursAgo);
          for (const entry of sorted) {
            usage = addCalls(usage, NOW - entry.hoursAgo * HOUR, { requests: entry.requests, errors: entry.errors });
          }
          const lastNow = NOW - sorted[sorted.length - 1]!.hoursAgo * HOUR;
          const storedWindow = sorted.filter((entry) => NOW - entry.hoursAgo * HOUR > lastNow - 24 * HOUR);
          for (const entry of usage) {
            expect(entry.hourStart).toBeGreaterThan(lastNow - 24 * HOUR);
          }
          expect(usage.reduce((sum, entry) => sum + entry.requests, 0)).toBe(storedWindow.reduce((sum, entry) => sum + entry.requests, 0));
          expect(usage.reduce((sum, entry) => sum + entry.errors, 0)).toBe(storedWindow.reduce((sum, entry) => sum + entry.errors, 0));
          const inWindow = sorted.filter((entry) => entry.hoursAgo < 24);
          expect(total24h(usage, NOW)).toBe(inWindow.reduce((sum, entry) => sum + entry.requests, 0));
          expect(errors24h(usage, NOW)).toBe(inWindow.reduce((sum, entry) => sum + entry.errors, 0));
          for (let i = 1; i < usage.length; i++) {
            expect(usage[i]!.hourStart).toBeGreaterThan(usage[i - 1]!.hourStart);
          }
        },
      ),
      {
        numRuns: 40,
        examples: [
          [
            [
              { hoursAgo: 30, requests: 5, errors: 0 },
              { hoursAgo: 2, requests: 3, errors: 1 },
              { hoursAgo: 0, requests: 2, errors: 0 },
              { hoursAgo: 0, requests: 1, errors: 1 },
            ],
          ],
        ],
      },
    );
  });
});

describe('rateLimitedUntil: the first rule that exists', () => {
  const indexer = (overrides = {}) => ({ usage: [], consecutiveRateLimits: 1, ...overrides });

  test('1. Retry-After in seconds', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 86_400 }), (seconds) => {
        expect(computeRateLimitedUntil({ retryAfter: String(seconds) }, indexer(), NOW)).toEqual({
          until: NOW + seconds * 1_000,
          reason: 'retryAfter',
        });
      }),
      { numRuns: 30, examples: [[0], [120]] },
    );
  });

  test('1. Retry-After as an HTTP date', () => {
    const at = new Date(NOW + 3 * HOUR).toUTCString();
    expect(computeRateLimitedUntil({ retryAfter: at }, indexer(), NOW)).toEqual({ until: Date.parse(at), reason: 'retryAfter' });
  });

  test('2. apilimits: apiNextAvailable, else apiOldestTime + 24 h', () => {
    expect(computeRateLimitedUntil({ apiLimits: { apiCurrent: 100, apiMax: 100, apiNextAvailable: NOW + HOUR } }, indexer(), NOW)).toEqual({
      until: NOW + HOUR,
      reason: 'apilimits',
    });
    expect(computeRateLimitedUntil({ apiLimits: { apiCurrent: 100, apiMax: 100, apiOldestTime: NOW - 20 * HOUR } }, indexer(), NOW)).toEqual({
      until: NOW + 4 * HOUR,
      reason: 'apilimits',
    });
  });

  test('3. own count: the end of the earliest hour whose expiry brings the total below the limit', () => {
    const usage = [
      { hourStart: hour(23), requests: 40, errors: 0 },
      { hourStart: hour(10), requests: 40, errors: 0 },
      { hourStart: hour(1), requests: 20, errors: 0 },
    ];
    // 100 of 100: the oldest hour leaves the window at its end plus 24 h, which leaves 60.
    expect(computeRateLimitedUntil({}, indexer({ usage, apiLimit: { max: 100, source: 'user' } }), NOW)).toEqual({
      until: hour(23) + 25 * HOUR,
      reason: 'ownCount',
    });
  });

  test('4. fallback: 1 h, 2 h, 4 h … capped at 24 h', async () => {
    expect(computeRateLimitedUntil({}, indexer({ consecutiveRateLimits: 1 }), NOW)).toEqual({ until: NOW + HOUR, reason: 'fallback' });
    expect(computeRateLimitedUntil({}, indexer({ consecutiveRateLimits: 2 }), NOW)).toEqual({ until: NOW + 2 * HOUR, reason: 'fallback' });
    expect(computeRateLimitedUntil({}, indexer({ consecutiveRateLimits: 3 }), NOW)).toEqual({ until: NOW + 4 * HOUR, reason: 'fallback' });
    expect(computeRateLimitedUntil({}, indexer({ consecutiveRateLimits: 5 }), NOW)).toEqual({ until: NOW + 16 * HOUR, reason: 'fallback' });
    expect(computeRateLimitedUntil({}, indexer({ consecutiveRateLimits: 6 }), NOW)).toEqual({ until: NOW + 24 * HOUR, reason: 'fallback' });
    await fc.assert(
      fc.property(fc.integer({ min: 6, max: 50 }), (consecutiveRateLimits) => {
        expect(computeRateLimitedUntil({}, indexer({ consecutiveRateLimits }), NOW)).toEqual({
          until: NOW + 24 * HOUR,
          reason: 'fallback',
        });
      }),
      { numRuns: 20, examples: [[9]] },
    );
  });

  test('an unreadable Retry-After falls through to the next rule', () => {
    expect(computeRateLimitedUntil({ retryAfter: 'soon' }, indexer(), NOW).reason).toBe('fallback');
  });
});

describe('shares', () => {
  const at = (max: number, requests: number) => ({ apiLimit: { max, source: 'user' as const }, usage: [{ hourStart: hour(1), requests, errors: 0 }] });

  test('background work stops at 80 % of a known limit, user-started work at 95 %', async () => {
    expect(shareLeft(at(100, 70), NOW, 'background')).toBe(10);
    expect(shareLeft(at(100, 70), NOW, 'user')).toBe(25);
    expect(shareLeft(at(100, 80), NOW, 'background')).toBe(0);
    expect(shareLeft(at(100, 80), NOW, 'user')).toBe(15);
    expect(shareLeft(at(100, 96), NOW, 'background')).toBe(0);
    expect(shareLeft(at(100, 96), NOW, 'user')).toBe(0);
    await fc.assert(
      fc.property(fc.integer({ min: 10, max: 5_000 }), fc.integer({ min: 0, max: 6_000 }), (max, requests) => {
        const bg = shareLeft(at(max, requests), NOW, 'background');
        const user = shareLeft(at(max, requests), NOW, 'user');
        expect(bg).toBeGreaterThanOrEqual(0);
        expect(user).toBeGreaterThanOrEqual(bg);
        expect(shareLeft(at(max, requests + 1), NOW, 'background')).toBe(bg > 0 ? bg - 1 : 0);
        expect(shareLeft(at(max, requests + 1), NOW, 'user')).toBe(user > 0 ? user - 1 : 0);
        expect(shareLeft(at(max, max), NOW, 'user')).toBe(0);
      }),
      { numRuns: 30 },
    );
  });

  test('without a known limit there is no share', () => {
    expect(shareLeft({ usage: [] }, NOW, 'background')).toBe(Infinity);
  });

  test('RSS uses at most a quarter of a known limit: every 58 minutes at 100 a day', async () => {
    expect(effectiveRssIntervalMinutes({ rssIntervalMinutes: 15, apiLimit: { max: 100, source: 'user' } })).toBe(58);
    expect(effectiveRssIntervalMinutes({ rssIntervalMinutes: 15, apiLimit: { max: 10_000, source: 'apilimits' } })).toBe(15);
    expect(effectiveRssIntervalMinutes({ rssIntervalMinutes: 20 })).toBe(20);
    await fc.assert(
      fc.property(fc.integer({ min: 5, max: 120 }), fc.integer({ min: 4, max: 20_000 }), (rssIntervalMinutes, max) => {
        const effective = effectiveRssIntervalMinutes({ rssIntervalMinutes, apiLimit: { max, source: 'apilimits' } });
        expect(effective).toBeGreaterThanOrEqual(rssIntervalMinutes);
        expect(1440 / effective).toBeLessThanOrEqual(max / 4);
        if (effective > rssIntervalMinutes) {
          expect(1440 / (effective - 1)).toBeGreaterThan(max / 4);
        }
      }),
      {
        numRuns: 30,
        examples: [
          [15, 100],
          [15, 10_000],
        ],
      },
    );
  });
});
