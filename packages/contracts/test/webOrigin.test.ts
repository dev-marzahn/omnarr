import { expect, test } from 'vite-plus/test';

import { trustedWebOrigin } from '../src/webOrigin.ts';

test('a configured web URL is the only trusted origin', () => {
  expect(trustedWebOrigin('http://nas.lan:3000', { webUrl: 'https://omnarr.example.net', webPort: '3000' })).toBe('https://omnarr.example.net');
  expect(trustedWebOrigin(undefined, { webUrl: 'https://omnarr.example.net' })).toBe('https://omnarr.example.net');
});

test('without one, any host on the web port', () => {
  expect(trustedWebOrigin('http://nas.lan:3000', {})).toBe('http://nas.lan:3000');
  expect(trustedWebOrigin('https://nas.lan', { webPort: '443' })).toBe('https://nas.lan');
  expect(trustedWebOrigin('http://nas.lan:3001', { webPort: '3000' })).toBeUndefined();
  expect(trustedWebOrigin('null', {})).toBeUndefined();
  expect(trustedWebOrigin(null, {})).toBeUndefined();
});
