import type { LibraryKind } from '@omnarr/contracts';

import { PLAYER_HOME } from './shells';

export const titlePath = (workId: string, unitId?: string): string => (unitId ? `/watch/${workId}?unit=${unitId}` : `/watch/${workId}`);

export const VIEWER_LIBRARY = `${PLAYER_HOME}/library`;

export const ON_THIS_PHONE = `${PLAYER_HOME}/downloads`;

export type ViewerBack = { label: 'Home' | 'Library'; to: { path: string; query?: Record<string, string> } };

export const HOME_BACK: ViewerBack = { label: 'Home', to: { path: PLAYER_HOME } };

export const libraryBack = (query: Record<string, string>): ViewerBack => ({ label: 'Library', to: { path: VIEWER_LIBRARY, query } });

export const seeAllPath = (kind: LibraryKind): string => `${VIEWER_LIBRARY}?type=${kind}`;
