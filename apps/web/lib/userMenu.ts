import type { Role } from '@omnarr/contracts';

export type UserMenuPlacement = 'sidebar' | 'rail' | 'bar';

export const ROLE_LABEL: Record<Role, string> = { admin: 'Administrator', viewer: 'Viewer' };

export type AccountItem = { label: string; icon: string; to: string };

const PASSWORD: AccountItem = { label: 'Password', icon: 'i-lucide-key-round', to: '/account/password' };

export const accountItems = (role: Role | null): AccountItem[] => (role === 'admin' ? [PASSWORD] : []);

export const avatarOnly = (placement: UserMenuPlacement) => placement !== 'sidebar';
