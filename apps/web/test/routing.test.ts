import { describe, expect, test } from 'vite-plus/test';

import { offlineRouteFor, routeFor } from '../lib/routing';
import { afterNavigation, type LastSeen, seen, switchTarget } from '../lib/shells';

describe('routeFor', () => {
  test('no admin: the create-admin page only', () => {
    const state = { adminExists: false } as const;
    expect(routeFor(state, null, '/setup', '/setup')).toBeUndefined();
    for (const path of ['/login', '/library', '/setup/address', '/watch']) expect(routeFor(state, null, path, path)).toBe('/setup');
  });

  test('an admin and no session: the sign-in page only, and /link keeps its code in next', () => {
    const state = { adminExists: true } as const;
    expect(routeFor(state, null, '/login', '/login')).toBeUndefined();
    for (const path of ['/setup', '/setup/usenet', '/library', '/watch']) expect(routeFor(state, null, path, path)).toBe('/login');
    expect(routeFor(state, null, '/link', '/link?code=KDRW-7HXP')).toBe('/login?next=%2Flink%3Fcode%3DKDRW-7HXP');
  });

  test("a session mid-way: setup pages up to the step are allowed; later steps, other pages, sign-in and create-admin go to the step's page", () => {
    const state = { adminExists: true, step: 'usenet' } as const;
    for (const path of ['/setup/address', '/setup/indexer', '/setup/usenet']) expect(routeFor(state, 'admin', path, path)).toBeUndefined();
    for (const path of ['/setup/torrents', '/setup/finish', '/library', '/system', '/login', '/setup', '/watch'])
      expect(routeFor(state, 'admin', path, path)).toBe('/setup/usenet');
  });

  test('existing media is a setup step like the others', () => {
    expect(routeFor({ adminExists: true, step: 'existingMedia' }, 'admin', '/setup/existing-media', '/setup/existing-media')).toBeUndefined();
    expect(routeFor({ adminExists: true, step: 'existingMedia' }, 'admin', '/library', '/library')).toBe('/setup/existing-media');
  });

  test('done: any setup address and the login page open the library; other pages, the Player included, are allowed', () => {
    const state = { adminExists: true, step: 'done' } as const;
    for (const path of ['/setup', '/setup/address', '/setup/finish', '/login']) expect(routeFor(state, 'admin', path, path)).toBe('/library');
    for (const path of ['/library', '/system', '/settings/indexers', '/settings/viewers', '/watch', '/watch/u1'])
      expect(routeFor(state, 'admin', path, path)).toBeUndefined();
  });

  test('a Viewer: the Player, /link, /account/tvs and /tv/* only; sign-in, setup and every admin page send them to it', () => {
    const state = { adminExists: true } as const;
    for (const path of ['/watch', '/watch/u1', '/watch/works/w1', '/link', '/account/tvs', '/tv/code', '/tv/who', '/tv/pin'])
      expect(routeFor(state, 'viewer', path, path)).toBeUndefined();
    for (const path of [
      '/',
      '/login',
      '/setup',
      '/setup/address',
      '/library',
      '/library/w1',
      '/settings/viewers',
      '/account/password',
      '/system',
      '/watchlist',
    ])
      expect(routeFor(state, 'viewer', path, path)).toBe('/watch');
  });

  test('TV mode still enforces Viewer role guard on admin paths and sends unsigned TVs to /tv/code', () => {
    const state = { adminExists: true, step: 'done' } as const;
    expect(routeFor(state, 'viewer', '/library', '/library?tv=1', { tv: true })).toBe('/watch');
    expect(routeFor(state, 'viewer', '/settings/viewers', '/settings/viewers?tv=1', { tv: true })).toBe('/watch');
    expect(routeFor(state, 'viewer', '/watch', '/watch?tv=1', { tv: true })).toBeUndefined();
    expect(routeFor(state, null, '/library', '/library', { tv: true, hasDeviceToken: false })).toBe('/tv/code');
    expect(routeFor(state, null, '/watch', '/watch', { tv: true, hasDeviceToken: false })).toBe('/tv/code');
    expect(routeFor(state, null, '/watch', '/watch', { tv: true, hasDeviceToken: true })).toBeUndefined();
    expect(routeFor(state, null, '/tv/who', '/tv/who', { tv: true, hasDeviceToken: true })).toBeUndefined();
  });
});

describe('offlineRouteFor', () => {
  test('a Viewer who signed out here gets only the sign-in page', () => {
    expect(offlineRouteFor({ signedOut: true }, '/login')).toBeUndefined();
    for (const path of ['/', '/watch', '/watch/downloads', '/watch/play/u1']) expect(offlineRouteFor({ signedOut: true }, path)).toBe('/login');
  });

  test('the Viewer last signed in moves around freely, and is never asked to sign in', () => {
    const ana = { signedOut: false, viewerId: 'ana' } as const;
    for (const path of ['/watch/downloads', '/watch/play/u1']) expect(offlineRouteFor(ana, path)).toBeUndefined();
    expect(offlineRouteFor(ana, '/login')).toBe('/watch/downloads');
  });
});

describe('the shell switch', () => {
  const visit = (pages: string[]) => pages.reduce<LastSeen>((lastSeen, fullPath) => seen(lastSeen, fullPath.split('?')[0]!, fullPath), {});

  test('nothing seen yet since the page loaded (a reload starts over): Watch opens the library, Admin the admin home', () => {
    expect(switchTarget('player', {})).toBe('/watch');
    expect(switchTarget('admin', {})).toBe('/library');
  });

  test('each switch returns to the last page seen on the other side, query included', () => {
    const lastSeen = visit(['/library', '/settings/indexers', '/watch?q=dune', '/watch/w1?season=2']);
    expect(switchTarget('admin', lastSeen)).toBe('/settings/indexers');
    expect(switchTarget('player', lastSeen)).toBe('/watch/w1?season=2');
    expect(switchTarget('admin', visit(['/library?kind=movies&view=list']))).toBe('/library?kind=movies&view=list');
  });

  test('setup and the root belong to neither shell', () => {
    expect(visit(['/system', '/setup/finish', '/'])).toEqual({ admin: '/system' });
  });

  test('reaching sign-in, by signing out or by a session the server ended, forgets the last pages', () => {
    expect(visit(['/system', '/watch/w1', '/login'])).toEqual({});
  });

  test('a navigation that failed (aborted, cancelled, duplicated) is not recorded', () => {
    const before: LastSeen = { admin: '/system' };
    expect(afterNavigation(before, { path: '/settings/indexers', fullPath: '/settings/indexers' }, new Error('aborted'))).toBe(before);
    expect(afterNavigation(before, { path: '/settings/indexers', fullPath: '/settings/indexers' }, undefined)).toEqual({ admin: '/settings/indexers' });
  });
});
