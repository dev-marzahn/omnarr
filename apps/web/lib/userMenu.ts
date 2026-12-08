import type { Role } from '@omnarr/contracts';

import { TVS_PATH } from './shells';

export type UserMenuPlacement = 'sidebar' | 'rail' | 'bar';

export const ROLE_LABEL: Record<Role, string> = { admin: 'Administrator', viewer: 'Viewer' };

export type AccountItem = { label: string; icon: string; to: string };

const PASSWORD: AccountItem = { label: 'Password', icon: 'i-lucide-key-round', to: '/account/password' };
const YOUR_TVS: AccountItem = { label: 'Your TVs', icon: 'i-lucide-tv', to: TVS_PATH };

export const accountItems = (role: Role | null): AccountItem[] => {
  if (role === 'admin') return [PASSWORD, YOUR_TVS];
  if (role === 'viewer') return [YOUR_TVS];
  return [];
};

export const avatarOnly = (placement: UserMenuPlacement) => placement !== 'sidebar';
