import { createHash } from 'node:crypto';

import {
  CODE_LOOKUP_MAX_FAILURES,
  CODE_LOOKUP_WINDOW_MS,
  DEVICE_CODE_LIFETIME_MS,
  DEVICE_CODE_POLL_INTERVAL_MS,
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_OTT_LIFETIME_MS,
  MAX_PENDING_DEVICE_CODES,
  PIN_LOCKOUT_ATTEMPTS,
  PIN_LOCKOUT_MS,
  PIN_SIGN_OUT_ATTEMPTS,
  type ViewerDto,
} from '@omnarr/contracts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { api, components, internal } from '../convex/_generated/api';
import { findUser } from '../convex/lib/authAccounts';
import { setup, shippedProfile, type Backend } from './setup';
import { probeViewer, viewerProbe } from './viewerProbe';

const ORIGIN = 'http://192.168.1.20:3000';
const jsonHeaders = { 'content-type': 'application/json', origin: ORIGIN };

let t: Backend;
let admin: ReturnType<Backend['withIdentity']>;
let adminId: string;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
  process.env.SETUP_PASSWORD_HASH = createHash('sha256').update('setup-pw').digest('hex');
  process.env.BETTER_AUTH_SECRET = 'test-better-auth-secret-0123456789abcdef';
  process.env.CONVEX_SITE_URL = 'http://127.0.0.1:3211';
  t = setup(viewerProbe);
  await t.run((ctx) => ctx.db.insert('releaseProfiles', shippedProfile()));
  await t.action(api.api.setup.createAdmin, {
    setupPassword: 'setup-pw',
    username: 'Leon',
    password: 'admin-password',
    locale: 'en-US',
  });
  adminId = (await t.run((ctx) => findUser(ctx, 'username', 'leon')))!._id;
  admin = await sessionFor(adminId);
});

afterEach(() => {
  vi.useRealTimers();
});

async function sessionFor(userId: string) {
  const sessionId = await t.run(async (ctx) => {
    const now = Date.now();
    const session: { _id: string } = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'session',
        data: { userId, token: `token-${userId}-${now}`, expiresAt: now + 3_600_000, createdAt: now, updatedAt: now },
      },
    });
    return session._id;
  });
  return t.withIdentity({ subject: userId, sessionId });
}

async function createViewer(username: string, password = 'viewer-password'): Promise<ViewerDto> {
  const result = await admin.action(api.api.viewers.create, { username, password });
  if (!('viewer' in result)) throw new Error(`not created: ${result.error}`);
  return result.viewer;
}

const verifyOtt = (token: string) =>
  t.fetch('/api/auth/device/exchange', {
    method: 'POST',
    headers: { ...jsonHeaders, 'better-auth-cookie': '' },
    body: JSON.stringify({ token }),
  });

const cookieOf = (response: Response) =>
  response.headers
    .get('set-better-auth-cookie')!
    .split(/,\s*(?=[^;,=\s]+=)/)
    .map((part) => part.split(';')[0]!.trim())
    .join('; ');

const getSessionWithCookie = (cookie: string) =>
  t.fetch('/api/auth/get-session', {
    method: 'GET',
    headers: { ...jsonHeaders, 'better-auth-cookie': cookie },
  });

const requestCodeOk = (args: { deviceToken?: string; deviceKind?: string; deviceModel?: string } = {}) => t.mutation(api.devices.code.requestCode, args);

async function signInViewerOnDevice(
  approver: ReturnType<Backend['withIdentity']>,
  viewerId: string,
  options: { deviceToken?: string; deviceKind?: string; deviceModel?: string; deviceName?: string } = {},
) {
  const requested = await requestCodeOk({
    deviceToken: options.deviceToken,
    deviceKind: options.deviceKind,
    deviceModel: options.deviceModel,
  });
  const approved = await approver.mutation(api.devices.code.approveCode, {
    code: requested.code,
    viewerId,
    deviceName: options.deviceName,
  });
  if (!('ok' in approved)) throw new Error(`approve failed: ${approved.error}`);
  const polled = await t.mutation(api.devices.code.pollCode, { pollToken: requested.pollToken });
  if (polled.status !== 'approved') throw new Error(`poll failed: ${polled.status}`);
  return {
    deviceId: polled.deviceId,
    deviceToken: polled.deviceToken ?? options.deviceToken!,
    oneTimeToken: polled.oneTimeToken,
    viewer: polled.viewer,
  };
}

describe('device-code request, expiry, reuse, rate limiting and purge', () => {
  test('a TV asks for an 8-character code with no session, polls pending, is rate limited, and expires after 10 minutes', async () => {
    const requested = await requestCodeOk({
      deviceKind: 'Fire TV',
      deviceModel: 'Fire TV Stick 4K',
    });
    expect(requested.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/);
    expect(requested.pollToken.length).toBeGreaterThanOrEqual(32);
    const lifetime = requested.expiresAt - Date.now();
    expect(lifetime).toBeGreaterThanOrEqual(DEVICE_CODE_LIFETIME_MS);
    expect(lifetime).toBeLessThanOrEqual(DEVICE_CODE_LIFETIME_MS + 10);
    expect(requested.pollIntervalMs).toBe(DEVICE_CODE_POLL_INTERVAL_MS);

    expect(await t.mutation(api.devices.code.pollCode, { pollToken: requested.pollToken })).toEqual({ status: 'pending' });

    const tooFast = await t.mutation(api.devices.code.pollCode, { pollToken: requested.pollToken });
    expect(tooFast).toEqual({ status: 'slowDown', retryAfterMs: DEVICE_CODE_POLL_INTERVAL_MS });

    vi.advanceTimersByTime(DEVICE_CODE_POLL_INTERVAL_MS + 1);
    expect(await t.mutation(api.devices.code.pollCode, { pollToken: requested.pollToken })).toEqual({ status: 'pending' });

    vi.advanceTimersByTime(DEVICE_CODE_LIFETIME_MS);
    expect(await t.mutation(api.devices.code.pollCode, { pollToken: requested.pollToken })).toEqual({ status: 'expired' });
    expect(await admin.mutation(api.devices.code.lookupCode, { code: requested.code })).toEqual({ status: 'expired' });
    expect(await admin.mutation(api.devices.code.approveCode, { code: requested.code, viewerId: adminId })).toEqual({
      error: 'expired',
    });
  });

  test('a used or unknown code is refused, 5 wrong codes in a minute rate-limit the phone even across valid lookups', async () => {
    const viewer = await createViewer('Mara');
    const asMara = await sessionFor(viewer.id);
    const requested = await requestCodeOk();

    expect(await asMara.mutation(api.devices.code.approveCode, { code: requested.code, viewerId: viewer.id })).toEqual({
      ok: true,
      viewerUsername: 'Mara',
    });
    expect(await asMara.mutation(api.devices.code.approveCode, { code: requested.code, viewerId: viewer.id })).toEqual({
      error: 'alreadyUsed',
    });

    const firstPoll = await t.mutation(api.devices.code.pollCode, { pollToken: requested.pollToken });
    expect(firstPoll.status).toBe('approved');
    expect(await t.mutation(api.devices.code.pollCode, { pollToken: requested.pollToken })).toEqual({ status: 'used' });
    expect(await asMara.mutation(api.devices.code.lookupCode, { code: requested.code })).toEqual({ status: 'used' });
    expect(await t.mutation(api.devices.code.pollCode, { pollToken: 'unknown-token' })).toEqual({ status: 'invalid' });

    const second = await requestCodeOk();
    for (let attempt = 1; attempt < CODE_LOOKUP_MAX_FAILURES; attempt++) {
      expect(await asMara.mutation(api.devices.code.lookupCode, { code: 'ZZZZ-9999' })).toEqual({ status: 'notFound' });
      expect((await asMara.mutation(api.devices.code.lookupCode, { code: second.code })).status).toBe('pending');
    }
    expect(await asMara.mutation(api.devices.code.lookupCode, { code: 'ZZZZ-9999' })).toEqual({ status: 'rateLimited' });
    expect(await asMara.mutation(api.devices.code.lookupCode, { code: second.code })).toEqual({ status: 'rateLimited' });

    vi.advanceTimersByTime(CODE_LOOKUP_WINDOW_MS + 1);
    expect((await asMara.mutation(api.devices.code.lookupCode, { code: second.code })).status).toBe('pending');
  });

  test('requestCode evicts the oldest code at the cap and purgeExpired clears only device TTL rows', async () => {
    const mara = await createViewer('Mara');
    const asMara = await sessionFor(mara.id);

    const oldest = await requestCodeOk();
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 1; i < MAX_PENDING_DEVICE_CODES; i++) {
        await ctx.db.insert('deviceCodes', {
          userCode: `TEST${String(i).padStart(4, '0')}`,
          pollTokenHash: `hash-${i}`,
          status: 'pending',
          createdAt: now + i,
          expiresAt: now + DEVICE_CODE_LIFETIME_MS + i,
        });
      }
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: 'verification',
          data: {
            identifier: 'other-feature:keep-me',
            value: 'val',
            expiresAt: now - 1000,
            createdAt: now - 2000,
            updatedAt: now - 2000,
          },
        },
      });
    });

    const newest = await requestCodeOk();
    expect(newest.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/);
    expect(await t.mutation(api.devices.code.pollCode, { pollToken: oldest.pollToken })).toEqual({ status: 'invalid' });
    const countAtCap = await t.run(async (ctx) => (await ctx.db.query('deviceCodes').collect()).length);
    expect(countAtCap).toBe(MAX_PENDING_DEVICE_CODES);

    await asMara.mutation(api.devices.code.lookupCode, { code: 'ZZZZ-9999' });
    const approved = await asMara.mutation(api.devices.code.approveCode, { code: newest.code, viewerId: mara.id });
    expect(approved).toEqual({ ok: true, viewerUsername: 'Mara' });
    await t.mutation(api.devices.code.pollCode, { pollToken: newest.pollToken });

    vi.advanceTimersByTime(DEVICE_CODE_LIFETIME_MS + DEVICE_OTT_LIFETIME_MS + CODE_LOOKUP_WINDOW_MS + 10_000);
    for (let batch = 0; batch < 6; batch++) {
      await t.mutation(internal.devices.ttl.purgeExpired, {});
    }

    const remaining = await t.run(async (ctx) => ({
      codes: await ctx.db.query('deviceCodes').collect(),
      attempts: await ctx.db.query('deviceCodeAttempts').collect(),
      verifications: (
        (await ctx.runQuery(components.betterAuth.adapter.findMany, {
          model: 'verification',
          paginationOpts: { numItems: 50, cursor: null },
        })) as { page: { identifier: string }[] }
      ).page.map((row) => row.identifier),
    }));
    expect(remaining).toEqual({ codes: [], attempts: [], verifications: ['other-feature:keep-me'] });
  });
});

describe('phone approval authorization and TV naming', () => {
  test('a Viewer approves only for themselves, while an Admin can approve for any Viewer', async () => {
    const mara = await createViewer('Mara');
    const kim = await createViewer('Kim');
    const asMara = await sessionFor(mara.id);

    const requested = await requestCodeOk({
      deviceKind: 'Fire TV',
      deviceModel: 'Fire TV Stick 4K',
    });
    const maraLookup = await asMara.mutation(api.devices.code.lookupCode, { code: requested.code });
    expect(maraLookup).toEqual({
      status: 'pending',
      code: requested.code,
      expiresAt: requested.expiresAt,
      isFirstViewer: true,
      deviceName: null,
      deviceKind: 'Fire TV',
      deviceModel: 'Fire TV Stick 4K',
      viewers: [{ id: mara.id, username: 'Mara', role: 'viewer' }],
      defaultViewerId: mara.id,
    });

    expect(await asMara.mutation(api.devices.code.approveCode, { code: requested.code, viewerId: kim.id })).toEqual({
      error: 'forbidden',
    });

    const adminLookup = await admin.mutation(api.devices.code.lookupCode, { code: requested.code });
    expect(adminLookup.status).toBe('pending');
    if (adminLookup.status === 'pending') {
      expect(adminLookup.viewers.map((v) => v.username)).toEqual(['Leon', 'Mara', 'Kim']);
    }

    expect(
      await admin.mutation(api.devices.code.approveCode, {
        code: requested.code,
        viewerId: kim.id,
        deviceName: 'X'.repeat(DEVICE_NAME_MAX_LENGTH + 1),
      }),
    ).toEqual({ error: 'nameTooLong' });

    expect(
      await admin.mutation(api.devices.code.approveCode, {
        code: requested.code,
        viewerId: kim.id,
        deviceName: 'Bedroom TV',
      }),
    ).toEqual({ ok: true, viewerUsername: 'Kim' });
  });

  test('named and unnamed approvals store and display the TV name or kind and model, and later Viewers keep it', async () => {
    const mara = await createViewer('Mara');
    const kim = await createViewer('Kim');
    const asMara = await sessionFor(mara.id);
    const asKim = await sessionFor(kim.id);

    const namedTv = await signInViewerOnDevice(asMara, mara.id, {
      deviceKind: 'Fire TV',
      deviceModel: 'Fire TV Stick 4K',
      deviceName: 'Living room',
    });
    await signInViewerOnDevice(asKim, kim.id, {
      deviceToken: namedTv.deviceToken,
      deviceName: 'Should Be Ignored',
    });

    const unnamedTv = await signInViewerOnDevice(asMara, mara.id, {
      deviceKind: 'Android TV',
      deviceModel: 'Shield TV',
    });

    const { devices, truncated } = await admin.query(api.devices.viewers.listDevices, {});
    expect(truncated).toBe(false);
    const byId = new Map(devices.map((device) => [device.id, device]));
    expect(byId.get(namedTv.deviceId)).toMatchObject({
      name: 'Living room',
      kind: 'Fire TV',
      model: 'Fire TV Stick 4K',
      displayName: 'Living room',
    });
    expect(byId.get(unnamedTv.deviceId)).toMatchObject({
      name: null,
      kind: 'Android TV',
      model: 'Shield TV',
      displayName: 'Android TV · Shield TV',
    });
  });

  test('an unsigned caller cannot look up or approve a code', async () => {
    const requested = await requestCodeOk();
    await expect(t.mutation(api.devices.code.lookupCode, { code: requested.code })).rejects.toThrow(/unauthorized/);
    await expect(t.mutation(api.devices.code.approveCode, { code: requested.code, viewerId: adminId })).rejects.toThrow(/unauthorized/);
  });
});

describe('TV session exchange and several Viewers per device', () => {
  test('polling an approved code mints a real Better Auth session, a second code adds a second Viewer, and a TV off over 30 days keeps them', async () => {
    const mara = await createViewer('Mara');
    const kim = await createViewer('Kim');
    const asMara = await sessionFor(mara.id);
    const asKim = await sessionFor(kim.id);

    const first = await signInViewerOnDevice(asMara, mara.id, { deviceName: 'Living Room TV' });
    const ottResp = await verifyOtt(first.oneTimeToken);
    expect(ottResp.status).toBe(200);
    const maraCookie = cookieOf(ottResp);
    const maraSession = (await (await getSessionWithCookie(maraCookie)).json()) as { user: { id: string; username: string } };
    expect(maraSession.user.id).toBe(mara.id);

    expect((await verifyOtt(first.oneTimeToken)).status).not.toBe(200);

    const second = await signInViewerOnDevice(asKim, kim.id, { deviceToken: first.deviceToken });
    expect(second.deviceId).toBe(first.deviceId);
    const secondOttResp = await verifyOtt(second.oneTimeToken);
    expect(secondOttResp.status).toBe(200);

    const maraStillActive = (await (await getSessionWithCookie(maraCookie)).json()) as { user: { id: string } } | null;
    expect(maraStillActive?.user.id).toBe(mara.id);

    vi.advanceTimersByTime(365 * 24 * 60 * 60 * 1000);
    const maraAfterYear = (await (await getSessionWithCookie(maraCookie)).json()) as { user: { id: string } } | null;
    expect(maraAfterYear?.user.id).toBe(mara.id);
    const viewers = await t.query(api.devices.viewers.listViewers, { deviceToken: first.deviceToken });
    expect(viewers).toEqual([
      { id: mara.id, username: 'Mara', hasPin: false, lockedUntil: null },
      { id: kim.id, username: 'Kim', hasPin: false, lockedUntil: null },
    ]);
    const switchedAfterYear = await t.mutation(api.devices.viewers.switchViewer, {
      deviceToken: first.deviceToken,
      viewerId: mara.id,
    });
    expect(switchedAfterYear).toMatchObject({ ok: true, viewer: { id: mara.id, username: 'Mara' } });
    if ('ok' in switchedAfterYear) {
      expect((await verifyOtt(switchedAfterYear.oneTimeToken)).status).toBe(200);
    }
  });
});

describe('Viewer switching and PINs', () => {
  test('switches without a password when no PIN is set, throttles at 5 wrong PINs for 5 minutes, and signs out at 10 in a row', async () => {
    const mara = await createViewer('Mara');
    const kim = await createViewer('Kim');
    const asMara = await sessionFor(mara.id);
    const asKim = await sessionFor(kim.id);

    const tv1 = await signInViewerOnDevice(asMara, mara.id);
    const maraTv1Cookie = cookieOf(await verifyOtt(tv1.oneTimeToken));
    await signInViewerOnDevice(asKim, kim.id, { deviceToken: tv1.deviceToken });
    const tv2 = await signInViewerOnDevice(asMara, mara.id);

    const switchedNoPin = await t.mutation(api.devices.viewers.switchViewer, {
      deviceToken: tv1.deviceToken,
      viewerId: mara.id,
    });
    expect(switchedNoPin).toMatchObject({ ok: true, viewer: { id: mara.id, username: 'Mara', role: 'viewer' } });
    if ('ok' in switchedNoPin) {
      expect((await verifyOtt(switchedNoPin.oneTimeToken)).status).toBe(200);
    }

    expect(await asMara.query(api.devices.pins.pinStatus, {})).toEqual({ hasPin: false });
    expect(await asMara.mutation(api.devices.pins.setPin, { pin: '123' })).toEqual({ error: 'invalidPin' });
    expect(await asMara.mutation(api.devices.pins.setPin, { pin: '12345' })).toEqual({ error: 'invalidPin' });
    expect(await asMara.mutation(api.devices.pins.setPin, { pin: '12ab' })).toEqual({ error: 'invalidPin' });
    expect(await asMara.mutation(api.devices.pins.setPin, { pin: '2468' })).toEqual({ ok: true });
    expect(await asMara.query(api.devices.pins.pinStatus, {})).toEqual({ hasPin: true });

    const storedPin = await t.run((ctx) =>
      ctx.db
        .query('viewerPins')
        .withIndex('by_viewer', (q) => q.eq('viewerId', mara.id))
        .unique(),
    );
    expect(storedPin?.pinHash).toBeDefined();
    expect(storedPin?.pinHash).not.toBe('2468');

    expect(await t.mutation(api.devices.viewers.switchViewer, { deviceToken: tv1.deviceToken, viewerId: mara.id })).toEqual({
      error: 'pinRequired',
    });

    for (let attempt = 1; attempt < PIN_LOCKOUT_ATTEMPTS; attempt++) {
      expect(
        await t.mutation(api.devices.viewers.switchViewer, {
          deviceToken: tv1.deviceToken,
          viewerId: mara.id,
          pin: '0000',
        }),
      ).toEqual({ error: 'wrongPin', attemptsRemaining: PIN_LOCKOUT_ATTEMPTS - attempt });
    }

    const locked = await t.mutation(api.devices.viewers.switchViewer, {
      deviceToken: tv1.deviceToken,
      viewerId: mara.id,
      pin: '0000',
    });
    expect(locked).toMatchObject({ error: 'locked' });
    if (!('error' in locked) || locked.error !== 'locked') throw new Error('expected locked');
    expect(locked.lockedUntil - Date.now()).toBeGreaterThanOrEqual(PIN_LOCKOUT_MS);
    expect(locked.lockedUntil - Date.now()).toBeLessThanOrEqual(PIN_LOCKOUT_MS + 10);

    expect(
      await t.mutation(api.devices.viewers.switchViewer, {
        deviceToken: tv1.deviceToken,
        viewerId: mara.id,
        pin: '2468',
      }),
    ).toEqual(locked);

    expect(
      await t.mutation(api.devices.viewers.switchViewer, {
        deviceToken: tv2.deviceToken,
        viewerId: mara.id,
        pin: '2468',
      }),
    ).toMatchObject({ ok: true });

    expect(
      await t.mutation(api.devices.viewers.switchViewer, {
        deviceToken: tv1.deviceToken,
        viewerId: kim.id,
      }),
    ).toMatchObject({ ok: true });

    vi.advanceTimersByTime(PIN_LOCKOUT_MS + 1);

    for (let attempt = PIN_LOCKOUT_ATTEMPTS + 1; attempt < PIN_SIGN_OUT_ATTEMPTS; attempt++) {
      expect(
        await t.mutation(api.devices.viewers.switchViewer, {
          deviceToken: tv1.deviceToken,
          viewerId: mara.id,
          pin: '0000',
        }),
      ).toEqual({ error: 'wrongPin', attemptsRemaining: PIN_SIGN_OUT_ATTEMPTS - attempt });
    }

    expect(
      await t.mutation(api.devices.viewers.switchViewer, {
        deviceToken: tv1.deviceToken,
        viewerId: mara.id,
        pin: '0000',
      }),
    ).toEqual({ error: 'signedOut' });
    expect(await (await getSessionWithCookie(maraTv1Cookie)).json()).toBeNull();
    expect((await t.query(api.devices.viewers.listViewers, { deviceToken: tv1.deviceToken })).map((v) => v.username)).toEqual(['Kim']);

    expect(await asMara.mutation(api.devices.pins.setPin, { pin: '1357' })).toEqual({ ok: true });
    expect(
      await t.mutation(api.devices.viewers.switchViewer, {
        deviceToken: tv2.deviceToken,
        viewerId: mara.id,
        pin: '1357',
      }),
    ).toMatchObject({ ok: true });

    expect(await asMara.mutation(api.devices.pins.clearPin, {})).toEqual({ ok: true });
    expect(await asMara.query(api.devices.pins.pinStatus, {})).toEqual({ hasPin: false });

    expect(await asMara.mutation(api.devices.pins.setPin, { pin: '9876' })).toEqual({ ok: true });
    expect(await admin.mutation(api.devices.pins.adminClearPin, { viewerId: mara.id })).toEqual({ ok: true });
    expect(await asMara.query(api.devices.pins.pinStatus, {})).toEqual({ hasPin: false });
    expect(await t.mutation(api.devices.viewers.switchViewer, { deviceToken: tv2.deviceToken, viewerId: mara.id })).toMatchObject({
      ok: true,
    });
  });

  test('concurrent wrong PINs stay atomic and a TV session requires and throttles currentPin on setPin and clearPin', async () => {
    const mara = await createViewer('Mara');
    const asMaraPhone = await sessionFor(mara.id);
    await asMaraPhone.mutation(api.devices.pins.setPin, { pin: '2468' });
    const tv = await signInViewerOnDevice(asMaraPhone, mara.id);

    await Promise.all(
      Array.from({ length: PIN_LOCKOUT_ATTEMPTS + 2 }, () =>
        t.mutation(api.devices.viewers.switchViewer, { deviceToken: tv.deviceToken, viewerId: mara.id, pin: '0000' }),
      ),
    );
    const attemptAfterLock = await t.run((ctx) =>
      ctx.db
        .query('devicePinAttempts')
        .withIndex('by_viewer', (q) => q.eq('viewerId', mara.id))
        .unique(),
    );
    expect(attemptAfterLock?.failures).toBe(PIN_LOCKOUT_ATTEMPTS);
    expect(attemptAfterLock?.lockedUntil).toBeGreaterThan(Date.now());

    vi.advanceTimersByTime(PIN_LOCKOUT_MS + 1);
    expect(await t.mutation(api.devices.viewers.switchViewer, { deviceToken: tv.deviceToken, viewerId: mara.id, pin: '2468' })).toMatchObject({
      ok: true,
    });

    const tvSessionId = await t.run(async (ctx) => {
      const membership = await ctx.db
        .query('deviceViewers')
        .withIndex('by_viewer', (q) => q.eq('viewerId', mara.id))
        .unique();
      const session = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: 'session',
        where: [{ field: 'token', value: membership!.sessionToken }],
      })) as { _id: string };
      return session._id;
    });
    const asMaraTv = t.withIdentity({ subject: mara.id, sessionId: tvSessionId });

    expect(await asMaraTv.mutation(api.devices.pins.setPin, { pin: '9999' })).toEqual({ error: 'currentPinRequired' });
    expect(await asMaraTv.mutation(api.devices.pins.clearPin, {})).toEqual({ error: 'currentPinRequired' });
    for (let i = 1; i < PIN_LOCKOUT_ATTEMPTS; i++) {
      expect(await asMaraTv.mutation(api.devices.pins.setPin, { pin: '9999', currentPin: '0000' })).toEqual({
        error: 'wrongPin',
        attemptsRemaining: PIN_LOCKOUT_ATTEMPTS - i,
      });
    }
    expect(await asMaraTv.mutation(api.devices.pins.setPin, { pin: '9999', currentPin: '0000' })).toMatchObject({
      error: 'locked',
    });

    vi.advanceTimersByTime(PIN_LOCKOUT_MS + 1);
    expect(await asMaraTv.mutation(api.devices.pins.setPin, { pin: '9999', currentPin: '2468' })).toEqual({ ok: true });
    expect(await asMaraTv.mutation(api.devices.pins.clearPin, { currentPin: '9999' })).toEqual({ ok: true });
  });
});

describe('removing a Viewer, signing out, revoking and deleting a Viewer', () => {
  test('removing a Viewer, signing out, and signOutAll end the right sessions on the device', async () => {
    const mara = await createViewer('Mara');
    const kim = await createViewer('Kim');
    const asMara = await sessionFor(mara.id);
    const asKim = await sessionFor(kim.id);

    const tv = await signInViewerOnDevice(asMara, mara.id);
    const maraCookie = cookieOf(await verifyOtt(tv.oneTimeToken));
    const tvKim = await signInViewerOnDevice(asKim, kim.id, { deviceToken: tv.deviceToken });
    const kimCookie = cookieOf(await verifyOtt(tvKim.oneTimeToken));

    expect(await asMara.mutation(api.devices.viewers.signOut, { deviceToken: tv.deviceToken })).toEqual({ ok: true });
    expect(await (await getSessionWithCookie(maraCookie)).json()).toBeNull();
    expect(((await (await getSessionWithCookie(kimCookie)).json()) as { user: { id: string } }).user.id).toBe(kim.id);
    expect((await t.query(api.devices.viewers.listViewers, { deviceToken: tv.deviceToken })).map((v) => v.username)).toEqual(['Kim']);

    expect(await t.mutation(api.devices.viewers.removeViewer, { deviceToken: tv.deviceToken, viewerId: kim.id })).toEqual({ ok: true });
    expect(await (await getSessionWithCookie(kimCookie)).json()).toBeNull();
    await expect(t.query(api.devices.viewers.listViewers, { deviceToken: tv.deviceToken })).rejects.toThrow(/unauthorized/);

    const tv2 = await signInViewerOnDevice(asMara, mara.id);
    const mara2Cookie = cookieOf(await verifyOtt(tv2.oneTimeToken));
    const tv2Kim = await signInViewerOnDevice(asKim, kim.id, { deviceToken: tv2.deviceToken });
    const kim2Cookie = cookieOf(await verifyOtt(tv2Kim.oneTimeToken));
    expect(await t.mutation(api.devices.viewers.signOutAll, { deviceToken: tv2.deviceToken })).toEqual({ ok: true });
    expect(await (await getSessionWithCookie(mara2Cookie)).json()).toBeNull();
    expect(await (await getSessionWithCookie(kim2Cookie)).json()).toBeNull();
    await expect(t.query(api.devices.viewers.listViewers, { deviceToken: tv2.deviceToken })).rejects.toThrow(/unauthorized/);
  });

  test('deleting a Viewer ends their device sessions and leaves no device or PIN rows', async () => {
    const mara = await createViewer('Mara');
    const asMara = await sessionFor(mara.id);
    await asMara.mutation(api.devices.pins.setPin, { pin: '4321' });
    const tv = await signInViewerOnDevice(asMara, mara.id);
    const maraCookie = cookieOf(await verifyOtt(tv.oneTimeToken));

    await t.mutation(api.devices.viewers.switchViewer, { deviceToken: tv.deviceToken, viewerId: mara.id, pin: '0000' });
    await asMara.mutation(api.devices.code.lookupCode, { code: 'ZZZZ-9999' });

    expect(await admin.mutation(api.api.viewers.remove, { id: mara.id })).toEqual({ ok: true });
    expect(await (await getSessionWithCookie(maraCookie)).json()).toBeNull();
    await expect(asMara.query(probeViewer, {})).rejects.toThrow(/unauthorized/);

    const leftover = await t.run(async (ctx) => ({
      devices: await ctx.db.query('devices').collect(),
      deviceViewers: await ctx.db.query('deviceViewers').collect(),
      viewerPins: await ctx.db.query('viewerPins').collect(),
      pinAttempts: await ctx.db.query('devicePinAttempts').collect(),
      codeAttempts: await ctx.db.query('deviceCodeAttempts').collect(),
    }));
    expect(leftover).toEqual({ devices: [], deviceViewers: [], viewerPins: [], pinAttempts: [], codeAttempts: [] });
  });

  test('a Viewer lists and revokes only their own TVs; an Admin lists all and revokes any; password reset ends TV sessions and removes listings', async () => {
    const mara = await createViewer('Mara');
    const kim = await createViewer('Kim');
    const asMara = await sessionFor(mara.id);
    const asKim = await sessionFor(kim.id);

    const tv = await signInViewerOnDevice(asMara, mara.id, { deviceKind: 'Fire TV', deviceModel: 'Fire TV Stick 4K', deviceName: 'Den TV' });
    await signInViewerOnDevice(asKim, kim.id, { deviceToken: tv.deviceToken });
    const kimOnlyTv = await signInViewerOnDevice(asKim, kim.id, { deviceKind: 'Android TV', deviceModel: 'Shield TV' });
    const kimCookie = cookieOf(await verifyOtt(kimOnlyTv.oneTimeToken));

    expect((await asMara.query(api.devices.viewers.listDevices, {})).devices.map((d) => d.id)).toEqual([tv.deviceId]);
    expect((await admin.query(api.devices.viewers.listDevices, {})).devices.map((d) => d.id).sort((a, b) => a.localeCompare(b))).toEqual(
      [tv.deviceId, kimOnlyTv.deviceId].sort((a, b) => a.localeCompare(b)),
    );

    expect(await asMara.mutation(api.devices.viewers.revokeDevice, { deviceId: tv.deviceId, viewerId: kim.id })).toEqual({
      error: 'forbidden',
    });
    expect(await asMara.mutation(api.devices.viewers.revokeDevice, { deviceId: tv.deviceId })).toEqual({ ok: true });
    expect((await t.query(api.devices.viewers.listViewers, { deviceToken: tv.deviceToken })).map((v) => v.username)).toEqual(['Kim']);

    expect(await admin.mutation(api.devices.viewers.revokeDevice, { deviceId: tv.deviceId })).toEqual({ ok: true });
    await expect(t.query(api.devices.viewers.listViewers, { deviceToken: tv.deviceToken })).rejects.toThrow(/unauthorized/);

    expect(await admin.action(api.api.viewers.resetPassword, { id: kim.id, password: 'new-viewer-password' })).toEqual({ ok: true });
    expect(await (await getSessionWithCookie(kimCookie)).json()).toBeNull();
    await expect(t.query(api.devices.viewers.listViewers, { deviceToken: kimOnlyTv.deviceToken })).rejects.toThrow(/unauthorized/);

    const asKimFresh = await sessionFor(kim.id);
    expect(await asKimFresh.query(api.devices.viewers.listDevices, {})).toEqual({ devices: [], truncated: false });
    expect(await admin.query(api.devices.viewers.listDevices, {})).toEqual({ devices: [], truncated: false });
    const kimMemberships = await t.run((ctx) =>
      ctx.db
        .query('deviceViewers')
        .withIndex('by_viewer', (q) => q.eq('viewerId', kim.id))
        .collect(),
    );
    expect(kimMemberships).toEqual([]);
  });
});
