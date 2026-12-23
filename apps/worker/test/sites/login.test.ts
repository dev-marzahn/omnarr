import type { IndexerRequest } from '@omnarr/contracts';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { download, rss, search, test as testIndexer } from '../../src/sites/engine.ts';
import { LANTERN_PAGE } from './fixtures.ts';
import {
  COOKIE_LOGIN,
  FORM_LOGIN,
  fragment,
  GET_LOGIN,
  html,
  LOGIN_FORM,
  POST_LOGIN,
  privateDefinition,
  PrivateSite,
  redirect,
  SITE,
  TORRENT,
} from './privateSite.ts';

const LANTERN: IndexerRequest = { fn: 'search', q: 'Lantern', categories: [], limit: 100, offset: 0 };
const TWO_ROWS = { ok: true, value: { items: [{}, {}] } };
const REJECTED = { ok: false, failure: { kind: 'authRejected', host: 'lantern.test', path: '/takelogin.php', siteMessage: 'Wrong name or password.' } };

const byPost = privateDefinition(POST_LOGIN);

const find = (site: PrivateSite, indexer = site.indexer()) => search(indexer, byPost, LANTERN, site.deps);
const latest = (site: PrivateSite, indexer = site.indexer()) => rss(indexer, byPost, site.deps);
const grab = (site: PrivateSite, indexer = site.indexer()) => download(indexer, byPost, `${SITE}/get/101.torrent`, site.deps);
const tryOut = (site: PrivateSite, indexer = site.indexer()) => testIndexer(indexer, byPost, site.deps);

const withWrongPassword = (site: PrivateSite) => site.indexer({ ...site.settings, password: 'wrong horse' });

describe('each login method signs in, and the search has its rows', () => {
  test("form: the page's own inputs, the user's, those read from the page, and the submit path", async () => {
    const site = new PrivateSite();
    expect(await search(site.indexer(), privateDefinition(FORM_LOGIN), LANTERN, site.deps)).toMatchObject(TWO_ROWS);
    const [submitted] = site.logins;
    expect(submitted).toMatchObject({ method: 'POST', url: `${SITE}/takelogin.php?step=2`, headers: { referer: `${SITE}/login.php` } });
    expect(Object.fromEntries(new URLSearchParams(submitted!.body))).toEqual({
      csrf: 'c5rf',
      username: site.user,
      password: 'correct horse',
      remember: '1',
      token: 't0k3n',
    });
    expect(site.takeCalls()).toEqual(['GET /login.php', 'POST /takelogin.php', 'GET /', 'GET /search/Lantern']);
  });

  test('post', async () => {
    const site = new PrivateSite();
    expect(await find(site)).toMatchObject(TWO_ROWS);
    expect(site.logins[0]!.body).toBe(`username=${site.user}&password=correct+horse`);
    expect(site.takeCalls()).toEqual(['POST /takelogin.php', 'GET /', 'GET /search/Lantern']);
  });

  test('get', async () => {
    const site = new PrivateSite();
    expect(await search(site.indexer(), privateDefinition(GET_LOGIN), LANTERN, site.deps)).toMatchObject(TWO_ROWS);
    expect(site.logins[0]).toMatchObject({ method: 'GET', url: `${SITE}/takelogin.php?username=${site.user}&password=correct+horse` });
  });

  test("cookie: no login request, and the user's own browser on every request", async () => {
    const site = new PrivateSite();
    site.sessions.add(`sid=${site.user}`);
    const settings = { cookie: `sid=${site.user}; theme=dark`, useragent: ' Mozilla/5.0 (Lantern) ' };
    const byCookie = privateDefinition(COOKIE_LOGIN);
    expect(await search(site.indexer(settings), byCookie, LANTERN, site.deps)).toMatchObject(TWO_ROWS);
    expect(await download(site.indexer(settings), byCookie, `${SITE}/get/101.torrent`, site.deps)).toEqual({
      ok: true,
      value: { kind: 'torrent', bytes: TORRENT },
    });
    expect(site.calls.map(({ headers }) => headers['user-agent'])).toEqual(['Mozilla/5.0 (Lantern)', 'Mozilla/5.0 (Lantern)']);
    expect(site.calls[0]!.headers.cookie).toBe(`sid=${site.user}; theme=dark`);
  });
});

test.each([
  ['another host', 'https://evil.test/collect'],
  ['the same host without encryption', 'http://lantern.test/takelogin.php'],
])('a login form that would send the password to %s is not submitted', async (_where, action) => {
  const site = new PrivateSite();
  site.loginForm = LOGIN_FORM.replace('/elsewhere.php', action);
  const definition = privateDefinition(FORM_LOGIN.replace('  submitpath: takelogin.php\n', ''));
  expect(await search(site.indexer(), definition, LANTERN, site.deps)).toMatchObject({ ok: false, failure: { kind: 'unexpectedPage' } });
  expect(site.takeCalls()).toEqual(['GET /login.php']);
});

describe('a site that has logged the user out', () => {
  const REQUESTS = [
    ['a search', find, 'GET /search/Lantern'],
    ['an RSS run', latest, 'GET /latest'],
    ['a grab', grab, 'GET /get/101.torrent'],
  ] as const;
  const ANSWERS = [
    ['its login form in place of the page', () => html(LOGIN_FORM)],
    ['its login form without html or body tags', () => fragment(`<!doctype html><title>Login</title>${LOGIN_FORM}`)],
    ['a bare message', () => fragment('You are not logged in')],
    ['a bare message, and refuses its front page', (path: string) => (path === '/' ? new Response('', { status: 403 }) : fragment('You are not logged in'))],
    ['a redirect to the login page', () => redirect('/login.php?returnto=x')],
    ['a redirect to the front page', (path: string) => (path === '/' ? html(LOGIN_FORM) : redirect('/'))],
    ['a redirect to the front page by its file name', (path: string) => (path === '/' ? html(LOGIN_FORM) : redirect('/index.php'))],
    ['HTTP 401', () => new Response('', { status: 401 })],
  ] as const;
  const cases = REQUESTS.flatMap(([name, act, request]) => ANSWERS.map(([answer, page]) => ({ name, act, request, answer, page })));

  test.each(cases)('$name answered with $answer logs in once and repeats once', async ({ act, request, page }) => {
    const site = new PrivateSite();
    site.loggedOutPage = page;
    await find(site);
    site.sessions.clear();
    site.takeCalls();
    expect(await act(site)).toMatchObject({ ok: true });
    expect(site.logins).toHaveLength(1);
    expect(site.takeCalls().filter((call) => call === request)).toHaveLength(2);
  });

  test.each(cases)('$name answered with $answer right after the login is a rejected login', async ({ act, page }) => {
    const site = new PrivateSite();
    site.loggedOutPage = page;
    site.keepsSessions = false;
    expect(await act(site)).toMatchObject({ ok: false, failure: { kind: 'authRejected' } });
    expect(site.logins).toHaveLength(1);
  });

  test('a search with no rows on a page for members is an empty page, not a logged-out one', async () => {
    const site = new PrivateSite();
    site.membersPage = '<p>No torrents found</p>';
    expect(await find(site)).toEqual({ ok: true, value: { items: [], offset: 0 } });
    expect(site.logins).toHaveLength(1);
  });

  describe('a site that answers a search with only a part of a page', () => {
    test('is still logged in when the part has rows', async () => {
      const site = new PrivateSite();
      site.membersAnswers.set('/search/Lantern', () => fragment(LANTERN_PAGE.replaceAll(/<\/?(?:html|body)>/g, '')));
      expect(await find(site)).toMatchObject(TWO_ROWS);
      expect(site.takeCalls()).toEqual(['POST /takelogin.php', 'GET /', 'GET /search/Lantern']);
    });

    test("is asked for the login's test page when the part has no rows", async () => {
      const site = new PrivateSite();
      site.membersAnswers.set('/search/Lantern', () => fragment('<p>No torrents found</p>'));
      expect(await find(site)).toEqual({ ok: true, value: { items: [], offset: 0 } });
      expect(site.takeCalls()).toEqual(['POST /takelogin.php', 'GET /', 'GET /search/Lantern', 'GET /']);
    });

    test('is still logged in when it sends a torrent as if it were a page', async () => {
      const site = new PrivateSite();
      site.membersAnswers.set('/get/101.torrent', () => new Response(TORRENT, { headers: { 'content-type': 'text/html' } }));
      expect(await grab(site)).toEqual({ ok: true, value: { kind: 'torrent', bytes: TORRENT } });
      expect(site.takeCalls()).toEqual(['POST /takelogin.php', 'GET /', 'GET /get/101.torrent']);
    });

    test('keeps its session when that test page is down', async () => {
      const site = new PrivateSite();
      await find(site);
      site.membersAnswers.set('/search/Lantern', () => fragment('<p>No torrents found</p>'));
      site.membersAnswers.set('/', () => new Response('', { status: 503 }));
      expect(await find(site)).toMatchObject({ ok: false, failure: { kind: 'httpError', httpStatus: 503 } });
      site.membersAnswers.delete('/');
      expect(await find(site)).toMatchObject({ ok: true });
      expect(site.logins).toHaveLength(1);
    });
  });
});

test('two searches at once with no session send one login', async () => {
  const site = new PrivateSite();
  expect(await Promise.all([find(site), find(site)])).toMatchObject([TWO_ROWS, TWO_ROWS]);
  expect(site.logins).toHaveLength(1);
});

describe('a login the site rejects', () => {
  test("fails with the site's own message, on one line of at most 200 characters", async () => {
    const site = new PrivateSite();
    expect(await find(site, withWrongPassword(site))).toMatchObject(REJECTED);

    const wordy = new PrivateSite();
    wordy.refusal = () => html(`<div class="error">Too many\n  tries. ${'Wait. '.repeat(60)}</div>`);
    expect(await find(wordy, withWrongPassword(wordy))).toMatchObject({ failure: { siteMessage: expect.stringMatching(/^Too many tries\. Wait\..{178}…$/) } });
  });

  test('is not sent again by searches and grabs until the next RSS run', async () => {
    const site = new PrivateSite();
    const wrong = withWrongPassword(site);
    await find(site, wrong);
    expect(await find(site, wrong)).toMatchObject(REJECTED);
    expect(await grab(site, wrong)).toMatchObject(REJECTED);
    expect(site.logins).toHaveLength(1);

    expect(await latest(site, wrong)).toMatchObject(REJECTED);
    expect(site.logins).toHaveLength(2);
    await find(site, wrong);
    expect(site.logins).toHaveLength(2);
  });

  test.each([400, 404, 422])('with HTTP %i and no message is not sent again by the next search', async (status) => {
    const site = new PrivateSite();
    site.refusal = () => new Response('', { status });
    const wrong = withWrongPassword(site);
    const rejected = { ok: false, failure: { kind: 'authRejected', httpStatus: status } };
    expect(await find(site, wrong)).toMatchObject(rejected);
    expect(await find(site, wrong)).toMatchObject(rejected);
    expect(site.logins).toHaveLength(1);
  });

  test('is sent by a connection test also while a search is having it rejected', async () => {
    const site = new PrivateSite();
    const wrong = withWrongPassword(site);
    expect(await Promise.all([find(site, wrong), tryOut(site, wrong)])).toMatchObject([REJECTED, REJECTED]);
    expect(site.logins).toHaveLength(2);
  });

  test('is sent again at once with changed settings, and by every connection test', async () => {
    const site = new PrivateSite();
    const wrong = withWrongPassword(site);
    await find(site, wrong);
    expect(await tryOut(site, wrong)).toMatchObject(REJECTED);
    expect(await tryOut(site, wrong)).toMatchObject(REJECTED);
    expect(site.logins).toHaveLength(3);
    expect(await find(site)).toMatchObject(TWO_ROWS);
  });

  test.each([
    ['down', 503, {}, 'httpError'],
    ['slow', 408, {}, 'httpError'],
    ['busy', 429, {}, 'rateLimited'],
    ['checking the browser', 403, { server: 'cloudflare' }, 'challenged'],
  ])('is not what a site that is %s did: the next search tries again', async (_what, status, headers, kind) => {
    const site = new PrivateSite();
    const accepts = site.password;
    site.password = 'not yet';
    site.refusal = () => new Response('<div class="error">Try again later</div>', { status, headers });
    const indexer = site.indexer({ ...site.settings, password: accepts });
    expect(await find(site, indexer)).toMatchObject({ ok: false, failure: { kind, httpStatus: status } });
    site.password = accepts;
    expect(await find(site, indexer)).toMatchObject(TWO_ROWS);
  });
});

describe('changed login details', () => {
  const twoLinks = { ...byPost, links: [`${SITE}/`, 'https://mirror.lantern.test/'] };

  test.each([
    ['username', { username: 'somebody else' }, `${SITE}/`],
    ['password', { password: 'new horse' }, `${SITE}/`],
    ['cookie', { cookie: 'sid=pasted' }, `${SITE}/`],
    ['site link', {}, 'https://mirror.lantern.test/'],
  ])('a changed %s logs in anew and never sends the old session again', async (_what, changed, baseUrl) => {
    const site = new PrivateSite();
    await search(site.indexer(), twoLinks, LANTERN, site.deps);
    const [old] = site.sessions;
    site.takeCalls();

    await search({ ...site.indexer({ ...site.settings, ...changed }), baseUrl }, twoLinks, LANTERN, site.deps);
    await search(site.indexer(), twoLinks, LANTERN, site.deps);
    expect(site.logins).toHaveLength(2);
    expect(site.calls.map(({ headers }) => headers.cookie)).not.toContain(old);
  });
});

describe('no text or password setting is in a failure', () => {
  const entities = (text: string) => Array.from(text, (char) => `&#${char.codePointAt(0)};`).join('');
  const named = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const spellings: Record<string, (text: string) => string> = {
    'as it is': entities,
    'escaped twice': (text) => named(named(text)),
    'URL-encoded': (text) => named(encodeURIComponent(text)),
    'form-encoded': (text) => named(new URLSearchParams([['', text]]).toString().slice(1)),
  };
  const length = { minLength: 6, maxLength: 10 };
  const password = fc.string({ ...length, unit: 'grapheme-ascii' }).filter((text) => text === text.trim());
  const unicodePassword = fc.array(fc.constantFrom('ß', 'é', 'ж', '日', '🔑', '&', '%', '+', ' ', "'", '<'), length).map((chars) => `ä${chars.join('')}ä`);

  test('when the site repeats the password, however it spells it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(password, unicodePassword), fc.constantFrom(...Object.keys(spellings)), async (secret, spelling) => {
        const site = new PrivateSite();
        site.refusal = () => html(`<div class="error">[[${spellings[spelling]!(secret)}]] is wrong</div>`);
        const result = await find(site, site.indexer({ ...site.settings, password: secret }));
        expect(result).toMatchObject({ failure: { siteMessage: '[[•••]] is wrong' } });
      }),
      { numRuns: 100 },
    );
  });

  test('when it is a part of the address', async () => {
    const site = new PrivateSite();
    site.loggedOutPage = () => new Response('', { status: 500 });
    const definition = privateDefinition(POST_LOGIN.replace('path: takelogin.php', 'path: "u/{{ .Config.password }}/in"'));
    const result = await search(site.indexer({ ...site.settings, password: 'pass&key' }), definition, LANTERN, site.deps);
    expect(site.calls[0]!.path).toBe('/u/pass&key/in');
    expect(result).toMatchObject({ failure: { path: '/u/•••/in' } });
  });
});

describe('pacing', () => {
  test('every login request takes a slot', async () => {
    const site = new PrivateSite();
    site.slots = 3;
    expect(await search(site.indexer(), privateDefinition(FORM_LOGIN), LANTERN, site.deps)).toMatchObject(TWO_ROWS);
    expect(site.slots).toBe(0);
  });

  test.each([0, 1])('a slot refused after %i login requests ends the search as paced, and the next search logs in', async (slots) => {
    const site = new PrivateSite();
    const definition = privateDefinition(FORM_LOGIN);
    site.slots = slots;
    expect(await search(site.indexer(), definition, LANTERN, site.deps)).toEqual({ ok: false, skipped: 'paced' });
    expect(site.calls).toHaveLength(slots);
    site.slots = 4;
    expect(await search(site.indexer(), definition, LANTERN, site.deps)).toMatchObject(TWO_ROWS);
  });
});

describe('Test connection', () => {
  test('logs in first, so wrong details fail it before any search', async () => {
    const site = new PrivateSite();
    expect(await tryOut(site, withWrongPassword(site))).toMatchObject(REJECTED);
    expect(site.takeCalls()).toEqual(['POST /takelogin.php']);
  });

  test('hands its login to the indexer added right after it, and logs in again once that login is old', async () => {
    const site = new PrivateSite();
    expect(await tryOut(site, site.indexer(site.settings, 'draft'))).toMatchObject({ ok: true });
    expect(await tryOut(site)).toMatchObject({ ok: true });
    expect(await latest(site)).toMatchObject(TWO_ROWS);
    expect(site.logins).toHaveLength(1);

    site.now += 6 * 60_000;
    expect(await tryOut(site)).toMatchObject({ ok: true });
    expect(site.logins).toHaveLength(2);
  });

  test('that fails leaves the session the indexer already has', async () => {
    const site = new PrivateSite();
    await find(site);
    const accepted = site.settings;
    site.password = 'changed on the site';
    site.now += 6 * 60_000;
    expect(await tryOut(site, site.indexer(accepted))).toMatchObject(REJECTED);
    expect(await find(site, site.indexer(accepted))).toMatchObject(TWO_ROWS);
  });
});
