import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import { CookieJar, type SiteRequest, siteRequest, siteUserAgent } from '../../src/sites/http.ts';

const SITE = 'https://lantern.test';
const CACHE = 'https://cache.test';
const API_KEY = 'k3y-of-the-user';

type Sent = { url: string; method: string | undefined; headers: Record<string, string>; body: unknown };

function fakeWeb(pages: Record<string, () => Response>) {
  const sent: Sent[] = [];
  const jar = new CookieJar();
  const request = (over: Partial<SiteRequest> & { url: string }) =>
    siteRequest(
      { method: 'GET', followRedirect: true, headers: { Authorization: `Bearer ${API_KEY}`, 'X-Client': 'lantern' }, ...over },
      {
        fetch: async (url, init) => {
          sent.push({ url, method: init.method, headers: init.headers as Record<string, string>, body: init.body });
          return pages[url]?.() ?? new Response('page');
        },
        pace: async (send) => await send(),
        jar,
        siteHosts: new Set(['lantern.test', 'login.lantern.test']),
        secrets: [API_KEY],
        userAgent: siteUserAgent(),
        encoding: 'UTF-8',
        timeoutMs: 1000,
      },
    );
  return { sent, jar, request };
}

const redirect =
  (location: string, { status = 302, cookie }: { status?: number; cookie?: string } = {}) =>
  () =>
    new Response(null, { status, headers: { location, ...(cookie ? { 'set-cookie': cookie } : {}) } });

afterEach(() => {
  vi.useRealTimers();
});

describe('redirects', () => {
  test('a redirect off the site drops its cookies and secret headers, and a redirect back has them again', async () => {
    const web = fakeWeb({ [`${SITE}/get`]: redirect(`${CACHE}/hop`), [`${CACHE}/hop`]: redirect(`${SITE}/file`) });
    web.jar.seed(`${SITE}/`, 'sid=abc; pass=x=y');

    expect(await web.request({ url: `${SITE}/get` })).toMatchObject({ ok: true, url: `${SITE}/file`, body: 'page' });

    const session = { cookie: 'sid=abc; pass=x=y', authorization: `Bearer ${API_KEY}`, 'x-client': 'lantern' };
    expect(web.sent.map(({ url }) => url)).toEqual([`${SITE}/get`, `${CACHE}/hop`, `${SITE}/file`]);
    expect(web.sent[0]!.headers).toMatchObject(session);
    expect(web.sent[1]!.headers).toEqual({ 'user-agent': expect.stringMatching(/^omnarr\//), 'x-client': 'lantern' });
    expect(web.sent[2]!.headers).toMatchObject(session);
  });

  test('a cookie set in the middle of a chain goes back only to the host that set it', async () => {
    const web = fakeWeb({
      [`${SITE}/get`]: redirect('https://login.lantern.test/check'),
      'https://login.lantern.test/check': redirect(`${SITE}/file`, { cookie: 'mid=1; Path=/; HttpOnly' }),
    });

    await web.request({ url: `${SITE}/get` });
    await web.request({ url: 'https://login.lantern.test/again' });

    expect(web.sent.map(({ headers }) => headers.cookie)).toEqual([undefined, undefined, undefined, 'mid=1']);
  });

  test('a redirect from https to http on the same site drops the cookies and secret headers until it is back on https', async () => {
    const web = fakeWeb({ [`${SITE}/get`]: redirect('http://lantern.test/get'), 'http://lantern.test/get': redirect(`${SITE}/file`) });
    web.jar.seed(`${SITE}/`, 'sid=abc');
    await web.request({ url: `${SITE}/get` });
    expect(web.sent.map(({ headers }) => [headers.cookie, headers.authorization])).toEqual([
      ['sid=abc', `Bearer ${API_KEY}`],
      [undefined, undefined],
      ['sid=abc', `Bearer ${API_KEY}`],
    ]);
  });

  test("the definition's own cookies are sent beside the jar's, and the jar's win", async () => {
    const web = fakeWeb({});
    web.jar.seed(`${SITE}/`, 'sid=new');
    await web.request({ url: `${SITE}/get`, headers: { Cookie: 'layout=wide; sid=old' } });
    expect(web.sent[0]!.headers.cookie).toBe('layout=wide; sid=new');
  });

  test.each([
    'http://qbittorrent:8080/api',
    'http://127.0.0.1/x',
    'http://[::ffff:127.0.0.1]/x',
    'http://localhost:8080/x',
    'http://169.254.1.1/x',
    'http://[::1]/x',
    'file:///etc/passwd',
  ])('a redirect to %s is not followed', async (location) => {
    const web = fakeWeb({ [`${SITE}/get`]: redirect(location) });
    expect(await web.request({ url: `${SITE}/get` })).toMatchObject({ ok: false, failure: { kind: 'httpError', httpStatus: 302, host: 'lantern.test' } });
    expect(web.sent).toHaveLength(1);
  });

  test('a redirect loop ends in a failure', async () => {
    const web = fakeWeb({ [`${SITE}/get`]: redirect('/get') });
    expect(await web.request({ url: `${SITE}/get` })).toMatchObject({ ok: false, failure: { kind: 'httpError', httpStatus: 302 } });
    expect(web.sent).toHaveLength(6);
  });

  test('a redirect the request does not follow names its host in the failure and its address beside it', async () => {
    const web = fakeWeb({ [`${SITE}/search`]: redirect('https://moved.test/login?back=search') });
    expect(await web.request({ url: `${SITE}/search`, followRedirect: false })).toEqual({
      ok: false,
      failure: { kind: 'httpError', code: expect.any(String), httpStatus: 302, redirectHost: 'moved.test', host: 'lantern.test', path: '/search' },
      redirectUrl: 'https://moved.test/login?back=search',
    });
    expect(web.sent).toHaveLength(1);
  });

  test('a posted form is sent again to the site when it asks for that, and never to another host', async () => {
    const web = fakeWeb({
      [`${SITE}/login`]: redirect('/login2', { status: 307 }),
      [`${SITE}/login2`]: redirect(`${CACHE}/login`, { status: 308 }),
    });
    const login = { url: `${SITE}/login`, method: 'POST', form: [['password', 'hunter2']] } satisfies Partial<SiteRequest>;

    expect(await web.request(login)).toMatchObject({ ok: false, failure: { redirectHost: 'cache.test' } });
    expect(web.sent.map(({ url, body }) => [url, body])).toEqual([
      [`${SITE}/login`, 'password=hunter2'],
      [`${SITE}/login2`, 'password=hunter2'],
    ]);
  });

  test('a form answered with a 302 goes on as a GET without the form', async () => {
    const web = fakeWeb({ [`${SITE}/login`]: redirect('/home') });
    await web.request({ url: `${SITE}/login`, method: 'POST', form: [['password', 'hunter2']] });
    expect(web.sent[1]).toMatchObject({ url: `${SITE}/home`, method: 'GET', body: undefined });
  });
});

describe('cookies a site expires', () => {
  const NOW = Date.UTC(2026, 11, 22, 12);

  test.each([
    'Max-Age=0',
    'Max-Age=-1',
    'Expires=Mon, 21 Dec 2026 12:00:00 GMT',
    'Expires=Mon, 21-Dec-2026 12:00:00 GMT',
    'Max-Age=0; Expires=Fri, 22 Jan 2027 12:00:00 GMT',
  ])('%s removes the cookie', async (attributes) => {
    vi.useFakeTimers({ now: NOW });
    const web = fakeWeb({ [`${SITE}/logout`]: () => new Response('bye', { headers: { 'set-cookie': `sid=gone; ${attributes}` } }) });
    web.jar.seed(`${SITE}/`, 'sid=abc; theme=dark');
    await web.request({ url: `${SITE}/logout` });
    await web.request({ url: `${SITE}/next` });
    expect(web.sent.map(({ headers }) => headers.cookie)).toEqual(['sid=abc; theme=dark', 'theme=dark']);
  });

  test.each(['Max-Age=60', 'Expires=Tue, 22 Dec 2026 12:01:00 GMT'])('%s sends the cookie until it has passed', async (attributes) => {
    vi.useFakeTimers({ now: NOW });
    const web = fakeWeb({ [`${SITE}/login`]: () => new Response('hi', { headers: { 'set-cookie': `sid=abc; ${attributes}` } }) });
    await web.request({ url: `${SITE}/login` });
    vi.setSystemTime(NOW + 59_000);
    await web.request({ url: `${SITE}/a` });
    vi.setSystemTime(NOW + 61_000);
    await web.request({ url: `${SITE}/b` });
    expect(web.sent.map(({ headers }) => headers.cookie)).toEqual([undefined, 'sid=abc', undefined]);
  });
});
