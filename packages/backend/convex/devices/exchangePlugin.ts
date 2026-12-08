import type { BetterAuthPlugin } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';

const VerificationRow = z.object({
  id: z.string(),
  value: z.string(),
  expiresAt: z.union([z.number(), z.date()]),
});

export const DEVICE_OTT_PREFIX = 'device-ott:';

export const deviceSessionExchange = (): BetterAuthPlugin => ({
  id: 'device-session-exchange',
  endpoints: {
    exchangeDeviceSession: createAuthEndpoint(
      '/device/exchange',
      {
        method: 'POST',
        body: z.object({ token: z.string() }),
      },
      async (ctx) => {
        const found: unknown = await ctx.context.adapter.findOne({
          model: 'verification',
          where: [{ field: 'identifier', value: `${DEVICE_OTT_PREFIX}${ctx.body.token}` }],
        });
        if (!found) throw ctx.error('BAD_REQUEST', { message: 'Invalid token' });
        const row = VerificationRow.parse(found);
        await ctx.context.adapter.delete({
          model: 'verification',
          where: [{ field: 'id', value: row.id }],
        });
        const expiresAt = row.expiresAt instanceof Date ? row.expiresAt.getTime() : row.expiresAt;
        if (expiresAt <= Date.now()) throw ctx.error('BAD_REQUEST', { message: 'Token expired' });
        const session = await ctx.context.internalAdapter.findSession(row.value);
        if (!session || new Date(session.session.expiresAt) <= new Date()) {
          throw ctx.error('BAD_REQUEST', { message: 'Session not found' });
        }
        await setSessionCookie(ctx, session);
        return ctx.json(session);
      },
    ),
  },
});
