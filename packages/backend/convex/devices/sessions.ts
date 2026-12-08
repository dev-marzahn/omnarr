import { DEVICE_OTT_LIFETIME_MS, DEVICE_SESSION_LIFETIME_MS } from '@omnarr/contracts';
import { z } from 'zod';

import { components } from '../_generated/api';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { DEVICE_OTT_PREFIX } from './exchangePlugin';
import { randomToken } from './tokens';

const AuthSessionRow = z.object({
  _id: z.string(),
  token: z.string(),
  userId: z.string(),
  expiresAt: z.number(),
});

export type AuthSession = z.infer<typeof AuthSessionRow>;

export async function createDeviceSession(ctx: MutationCtx, userId: string): Promise<{ sessionId: string; sessionToken: string }> {
  const now = Date.now();
  const sessionToken = randomToken(32);
  const created = AuthSessionRow.parse(
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'session',
        data: {
          userId,
          token: sessionToken,
          expiresAt: now + DEVICE_SESSION_LIFETIME_MS,
          createdAt: now,
          updatedAt: now,
        },
      },
    }),
  );
  return { sessionId: created._id, sessionToken: created.token };
}

export async function findActiveSession(ctx: QueryCtx, sessionToken: string, now: number): Promise<AuthSession | null> {
  const found: unknown = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: 'session',
    where: [{ field: 'token', value: sessionToken }],
  });
  if (found === null) return null;
  const session = AuthSessionRow.parse(found);
  return session.expiresAt > now ? session : null;
}

export async function findSessionById(ctx: QueryCtx, sessionId: string): Promise<AuthSession | null> {
  const found: unknown = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: 'session',
    where: [{ field: '_id', value: sessionId }],
  });
  return found === null ? null : AuthSessionRow.parse(found);
}

export async function deleteDeviceSession(ctx: MutationCtx, sessionToken: string): Promise<void> {
  await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
    input: { model: 'session', where: [{ field: 'token', value: sessionToken }] },
    paginationOpts: { numItems: 10, cursor: null },
  });
}

export async function createDeviceExchangeToken(ctx: MutationCtx, sessionToken: string): Promise<string> {
  const now = Date.now();
  const token = randomToken(32);
  await ctx.runMutation(components.betterAuth.adapter.create, {
    input: {
      model: 'verification',
      data: {
        identifier: `${DEVICE_OTT_PREFIX}${token}`,
        value: sessionToken,
        expiresAt: now + DEVICE_OTT_LIFETIME_MS,
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  return token;
}

const ExpiredVerificationPage = z.object({
  page: z.array(z.object({ _id: z.string(), identifier: z.string() })),
});

export async function purgeExpiredExchangeTokens(ctx: MutationCtx, now: number, limit = 100): Promise<void> {
  const { page } = ExpiredVerificationPage.parse(
    await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: 'verification',
      where: [{ field: 'expiresAt', operator: 'lte', value: now }],
      paginationOpts: { numItems: limit, cursor: null },
    }),
  );
  for (const row of page) {
    if (!row.identifier.startsWith(DEVICE_OTT_PREFIX)) continue;
    await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
      input: { model: 'verification', where: [{ field: '_id', value: row._id }] },
    });
  }
}
