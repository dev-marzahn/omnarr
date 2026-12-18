import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { originsFor } from '../convex/setup/origins';

const from = (origin?: string) => new Request('http://backend:3211/api/auth/sign-in/username', origin ? { headers: { origin } } : {});

const scheme = fc.constantFrom('http', 'https');
const host = fc.constantFrom('192.168.1.20', 'omnarr.lan', 'nas.local', '[fd00::2]', 'media-01.internal');
const port = fc.integer({ min: 1024, max: 65535 });

describe('with SITE_URL set: exact', () => {
  test('any request origin gets only the web URL', async () => {
    const siteUrl = 'https://omnarr.example.net';
    await fc.assert(
      fc.property(fc.option(fc.oneof(fc.webUrl(), fc.constant('http://192.168.1.20:3000')), { nil: undefined }), (origin) => {
        expect(originsFor(from(origin), { siteUrl, webPort: '3000' })).toEqual([siteUrl]);
      }),
    );
  });
});

describe('without SITE_URL: any host on the web port', () => {
  test('any http or https host on the configured web port is trusted', async () => {
    await fc.assert(
      fc.property(scheme, host, port, (s, h, p) => {
        const origin = `${s}://${h}:${p}`;
        expect(originsFor(from(origin), { webPort: String(p) })).toEqual([origin]);
      }),
    );
  });

  test('no explicit port counts as 80 for http and 443 for https', () => {
    expect(originsFor(from('http://omnarr.lan'), { webPort: '80' })).toEqual(['http://omnarr.lan']);
    expect(originsFor(from('https://omnarr.lan'), { webPort: '443' })).toEqual(['https://omnarr.lan']);
    expect(originsFor(from('https://omnarr.lan'), { webPort: '80' })).toEqual([]);
  });

  test('a wrong port, a path, a non-http scheme, or a non-URL origin is refused', async () => {
    const wrongPort = fc
      .tuple(
        scheme,
        host,
        port.filter((p) => p !== 3000),
      )
      .map(([s, h, p]) => `${s}://${h}:${p}`);
    const withPath = fc.tuple(scheme, host, fc.constantFrom('/path', '/a/b')).map(([s, h, path]) => `${s}://${h}:3000${path}`);
    const badScheme = fc.tuple(fc.constantFrom('ftp', 'ws', 'file'), host).map(([s, h]) => `${s}://${h}:3000`);
    const badOrigin = fc.oneof(wrongPort, withPath, badScheme, fc.constantFrom('null', 'garbage'));
    await fc.assert(
      fc.property(badOrigin, (origin) => {
        expect(originsFor(from(origin), { webPort: '3000' })).toEqual([]);
      }),
    );
  });

  test('no request or no Origin header trusts nothing', () => {
    expect(originsFor(undefined, { webPort: '3000' })).toEqual([]);
    expect(originsFor(from(), { webPort: '3000' })).toEqual([]);
  });

  test('WEB_PORT unset means 3000', () => {
    expect(originsFor(from('http://omnarr.lan:3000'), {})).toEqual(['http://omnarr.lan:3000']);
  });
});
