import { describe, expect, test } from 'vite-plus/test';

import { accountItems, avatarOnly } from '../lib/userMenu';

describe('the user menu', () => {
  test('a Viewer gets no Password item; the Admin does', () => {
    expect(accountItems('viewer')).toEqual([]);
    expect(accountItems(null)).toEqual([]);
    expect(accountItems('admin').map((item) => item.to)).toEqual(['/account/password']);
  });

  test('only the open sidebar shows the name; the rail and the bar show the avatar alone', () => {
    expect(avatarOnly('sidebar')).toBe(false);
    expect(avatarOnly('rail')).toBe(true);
    expect(avatarOnly('bar')).toBe(true);
  });
});
