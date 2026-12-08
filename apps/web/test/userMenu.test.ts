import { describe, expect, test } from 'vite-plus/test';

import { accountItems, avatarOnly } from '../lib/userMenu';

describe('the user menu', () => {
  test('a Viewer gets Your TVs only; the Admin gets Password and Your TVs; unsigned gets none', () => {
    expect(accountItems('viewer')).toEqual([{ label: 'Your TVs', icon: 'i-lucide-tv', to: '/account/tvs' }]);
    expect(accountItems(null)).toEqual([]);
    expect(accountItems('admin').map((item) => item.to)).toEqual(['/account/password', '/account/tvs']);
  });

  test('only the open sidebar shows the name; the rail and the bar show the avatar alone', () => {
    expect(avatarOnly('sidebar')).toBe(false);
    expect(avatarOnly('rail')).toBe(true);
    expect(avatarOnly('bar')).toBe(true);
  });
});
