import type { AuthClient } from './authClient';
import { isPlayerPath, isTvPath } from './shells';

export const TV_UA_TOKEN = 'OmnarrTV/';
export const TV_QUERY_KEY = 'tv';
export const TV_STORAGE_KEY = 'omnarr:tv-mode';

export const TV_MENU_IDS = ['home', 'library', 'languages', 'pin', 'switchViewer', 'signOut'] as const;
export type TvMenuId = (typeof TV_MENU_IDS)[number];

export type TvQueryValue = string | null | undefined | (string | null | undefined)[];
export type TvQueryInput = string | Record<string, TvQueryValue>;
export type SessionUser = AuthClient['$Infer']['Session']['user'];

export const isTvUserAgent = (userAgent: string): boolean => userAgent.includes(TV_UA_TOKEN);

export function tvQueryOverride(input: TvQueryInput): boolean | undefined {
  let raw: string | null | undefined;
  if (typeof input === 'string') {
    const search = input.startsWith('?') ? input.slice(1) : input;
    raw = new URLSearchParams(search).get(TV_QUERY_KEY);
  } else {
    const value = input[TV_QUERY_KEY];
    raw = Array.isArray(value) ? value[0] : value;
  }
  if (raw === '1') return true;
  if (raw === '0') return false;
  return undefined;
}

export function isTvMode(userAgent: string, query: TvQueryInput, stored = false): boolean {
  if (isTvUserAgent(userAgent)) return true;
  const override = tvQueryOverride(query);
  return override !== undefined ? override : stored;
}

export const isTvDocumentActive = (tv: boolean, path: string): boolean => tv && (isPlayerPath(path) || isTvPath(path));

export function sessionUserDisplayName(user: Pick<SessionUser, 'name' | 'username'> | null | undefined, fallback = 'Viewer'): string {
  return user?.username || user?.name || fallback;
}
