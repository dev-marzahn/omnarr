import { deviceDisplayName, type DeviceSummaryDto, type RevokeDeviceRequest, type RevokeDeviceResult } from '@omnarr/contracts';
import { describe, expect, test, vi } from 'vite-plus/test';
import { computed, ref } from 'vue';

import { signOutTv, signOutTvConfirm, TVS_COPY, tvsForViewer, tvsPageState, tvTimestamps } from '../lib/tvs';

function device(overrides: Partial<DeviceSummaryDto> & { id: string }): DeviceSummaryDto {
  const name = overrides.name ?? null;
  const kind = overrides.kind ?? null;
  const model = overrides.model ?? null;
  return {
    id: overrides.id,
    name,
    kind,
    model,
    displayName: overrides.displayName ?? deviceDisplayName({ name, kind, model }),
    createdAt: overrides.createdAt ?? Date.UTC(2026, 10, 12, 10, 0),
    lastSeenAt: overrides.lastSeenAt ?? Date.UTC(2026, 11, 8, 6, 30),
    viewers: overrides.viewers ?? [],
  };
}

test('tvTimestamps formats when the TV was added and when it was last used', () => {
  const tv = device({
    id: 'd1',
    createdAt: Date.UTC(2026, 10, 12, 10, 0),
    lastSeenAt: Date.UTC(2026, 11, 8, 6, 30),
  });
  const formatDate = (d: Date) => d.toISOString().slice(0, 10);
  const formatDateTime = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');
  expect(tvTimestamps(tv, formatDate, formatDateTime)).toBe('Added 2026-11-12 · Last used 2026-12-08 06:30');
});

describe('tvsForViewer', () => {
  const livingRoom = device({
    id: 'd1',
    name: 'Living room',
    kind: 'Fire TV',
    viewers: [
      { id: 'admin1', username: 'leon' },
      { id: 'v1', username: 'maya' },
    ],
  });
  const bedroom = device({
    id: 'd2',
    name: 'Bedroom',
    kind: 'Android TV',
    viewers: [{ id: 'v2', username: 'sam' }],
  });

  test('returns only the TVs a Viewer is signed in on, separating the Admin own TVs from other Viewers', () => {
    expect(tvsForViewer([livingRoom, bedroom], 'admin1').map((d) => d.id)).toEqual(['d1']);
    expect(tvsForViewer([livingRoom, bedroom], 'v1').map((d) => d.id)).toEqual(['d1']);
    expect(tvsForViewer([livingRoom, bedroom], 'v2').map((d) => d.id)).toEqual(['d2']);
    expect(tvsForViewer([livingRoom, bedroom], 'v3')).toEqual([]);
  });
});

describe('tvsPageState', () => {
  const tv = device({ id: 'd1', name: 'Living room', viewers: [{ id: 'v1', username: 'maya' }] });

  test('resolves error, loading, empty, truncatedEmpty, and ready states', () => {
    expect(tvsPageState({ error: new Error('boom'), loading: false, viewerId: 'v1', devices: [], truncated: false })).toEqual({
      kind: 'error',
      message: 'boom',
    });
    expect(tvsPageState({ error: null, loading: true, viewerId: 'v1', devices: [], truncated: false })).toEqual({ kind: 'loading' });
    expect(tvsPageState({ error: null, loading: false, viewerId: undefined, devices: [], truncated: false })).toEqual({ kind: 'loading' });
    expect(tvsPageState({ error: null, loading: false, viewerId: 'v1', devices: [], truncated: false })).toEqual({ kind: 'empty' });
    expect(tvsPageState({ error: null, loading: false, viewerId: 'v1', devices: [], truncated: true })).toEqual({ kind: 'truncatedEmpty' });
    expect(tvsPageState({ error: null, loading: false, viewerId: 'v1', devices: [tv], truncated: true })).toEqual({
      kind: 'ready',
      devices: [tv],
      viewerId: 'v1',
      truncated: true,
    });
  });
});

describe('signOutTvConfirm', () => {
  const named = device({ id: 'd1', name: 'Living room', kind: 'Fire TV', model: 'AFTMM' });
  const unnamed = device({ id: 'd2', kind: 'Fire TV', model: 'Fire TV Stick 4K' });

  test('uses device.displayName (the approved name, else kind and model) with an explicit subject', () => {
    expect(signOutTvConfirm(named, 'self')).toMatchObject({
      title: 'Sign out of Living room?',
      confirm: 'Sign out',
    });
    expect(signOutTvConfirm(unnamed, 'self')).toMatchObject({
      title: 'Sign out of Fire TV · Fire TV Stick 4K?',
      confirm: 'Sign out',
    });
    expect(signOutTvConfirm(named, { username: 'maya' })).toMatchObject({
      title: 'Sign maya out of Living room?',
      confirm: 'Sign out',
    });
  });
});

describe('signOutTv', () => {
  test('calls revokeDevice with deviceId and viewerId and the row leaves the reactive Viewer list', async () => {
    const queryResult = ref<DeviceSummaryDto[]>([
      device({
        id: 'd1',
        name: 'Living room',
        kind: 'Fire TV',
        viewers: [
          { id: 'admin1', username: 'leon' },
          { id: 'v1', username: 'maya' },
        ],
      }),
      device({
        id: 'd2',
        kind: 'Android TV',
        model: 'Shield',
        viewers: [{ id: 'v1', username: 'maya' }],
      }),
    ]);

    const mayaTvs = computed(() => tvsForViewer(queryResult.value, 'v1'));
    const adminTvs = computed(() => tvsForViewer(queryResult.value, 'admin1'));

    const revoke = vi.fn(async ({ deviceId, viewerId }: RevokeDeviceRequest): Promise<RevokeDeviceResult> => {
      queryResult.value = queryResult.value
        .map((d) => (d.id === deviceId ? { ...d, viewers: d.viewers.filter((v) => v.id !== viewerId) } : d))
        .filter((d) => d.viewers.length > 0);
      return { ok: true };
    });

    expect(mayaTvs.value.map((d) => d.displayName)).toEqual(['Living room', 'Android TV · Shield']);

    const outcome = await signOutTv(revoke, { deviceId: 'd1', viewerId: 'v1' });
    expect(outcome).toEqual({ ok: true });
    expect(revoke).toHaveBeenCalledWith({ deviceId: 'd1', viewerId: 'v1' });
    expect(mayaTvs.value.map((d) => d.displayName)).toEqual(['Android TV · Shield']);
    expect(adminTvs.value.map((d) => d.displayName)).toEqual(['Living room']);

    const adminOutcome = await signOutTv(revoke, { deviceId: 'd1', viewerId: 'admin1' });
    expect(adminOutcome).toEqual({ ok: true });
    expect(adminTvs.value).toEqual([]);
  });

  test('returns notices for notFound, forbidden, and thrown errors', async () => {
    expect(await signOutTv(async () => ({ error: 'notFound' }), { deviceId: 'd1', viewerId: 'v1' })).toEqual({
      notice: { title: TVS_COPY.alreadySignedOut, color: 'warning', icon: 'i-lucide-tv' },
    });
    expect(await signOutTv(async () => ({ error: 'forbidden' }), { deviceId: 'd1', viewerId: 'v1' })).toEqual({
      notice: { title: TVS_COPY.forbidden, color: 'error', icon: 'i-lucide-triangle-alert' },
    });
    expect(
      await signOutTv(
        async () => {
          throw new Error('network');
        },
        { deviceId: 'd1', viewerId: 'v1' },
      ),
    ).toEqual({
      notice: { title: TVS_COPY.failed, color: 'error', icon: 'i-lucide-triangle-alert' },
    });
  });
});
