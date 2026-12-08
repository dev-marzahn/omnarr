export type Shell = 'admin' | 'player';

export const ADMIN_HOME = '/library';
export const PLAYER_HOME = '/watch';
export const SIGN_IN_PATH = '/login';
export const LINK_PATH = '/link';
export const TVS_PATH = '/account/tvs';
export const TV_PATH = '/tv';
export const TV_LAYOUT = 'tv';
const HOME: Record<Shell, string> = { admin: ADMIN_HOME, player: PLAYER_HOME };

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export const isSetupPath = (path: string) => under(path, '/setup');
export const isPlayerPath = (path: string) => under(path, PLAYER_HOME);
export const isLinkPath = (path: string) => path === LINK_PATH;
export const isTvsPath = (path: string) => path === TVS_PATH;
export const isTvPath = (path: string) => under(path, TV_PATH);

export function layoutForRoute(metaLayout: string | false | undefined, tv: boolean): string | false | undefined {
  if (tv && metaLayout === 'player') return TV_LAYOUT;
  return metaLayout;
}

export type LastSeen = Partial<Record<Shell, string>>;

export function seen(lastSeen: LastSeen, path: string, fullPath: string): LastSeen {
  if (path === SIGN_IN_PATH) return {};
  if (path === '/' || isSetupPath(path) || isLinkPath(path) || isTvsPath(path) || isTvPath(path)) return lastSeen;
  return { ...lastSeen, [isPlayerPath(path) ? 'player' : 'admin']: fullPath };
}

export const afterNavigation = (lastSeen: LastSeen, to: { path: string; fullPath: string }, failure: unknown): LastSeen =>
  failure ? lastSeen : seen(lastSeen, to.path, to.fullPath);

export const switchTarget = (to: Shell, lastSeen: LastSeen): string => lastSeen[to] ?? HOME[to];
