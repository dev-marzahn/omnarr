import { randomUUID } from 'node:crypto';

import type { SiteSettings } from '@omnarr/contracts';

import { loadDefinition } from '../../src/sites/definition.ts';
import type { EngineDeps, EngineIndexer } from '../../src/sites/engine.ts';
import { PacedSkip } from '../../src/sites/http.ts';
import { LANTERN_PAGE, LANTERN_YML, variant } from './fixtures.ts';

export const NOW = Date.UTC(2026, 10, 20, 12);
export const SITE = 'https://lantern.test';
export const TORRENT = new TextEncoder().encode('d4:infodee');

const SETTINGS = `settings:
  - {name: username, type: text, label: Username}
  - {name: password, type: password, label: Password}
  - {name: cookie, type: text, label: Cookie}
  - {name: useragent, type: text, label: User-Agent}
`;

const SHARED_LOGIN = `  error:
    - selector: div.error
  test:
    path: /
    selector: a[href="/logout.php"]
`;

export const POST_LOGIN = `login:
  path: takelogin.php
  method: post
  inputs:
    username: "{{ .Config.username }}"
    password: "{{ .Config.password }}"
${SHARED_LOGIN}`;

export const GET_LOGIN = POST_LOGIN.replace('method: post', 'method: get');

export const COOKIE_LOGIN = `login:
  method: cookie
  inputs:
    cookie: "{{ .Config.cookie }}"
${SHARED_LOGIN}`;

export const FORM_LOGIN = `login:
  path: login.php
  submitpath: takelogin.php
  method: form
  form: form#login
  inputs:
    username: "{{ .Config.username }}"
    password: "{{ .Config.password }}"
  selectorinputs:
    token:
      selector: meta[name="token"]
      attribute: content
  getselectorinputs:
    step:
      selector: b.step
${SHARED_LOGIN}`;

export const privateYml = (login: string) =>
  variant(variant(variant(LANTERN_YML, 'type: public', 'type: private'), 'settings:\n', SETTINGS), '\nsearch:\n', `\n${login}\nsearch:\n`);

export function privateDefinition(login: string) {
  const loaded = loadDefinition(privateYml(login));
  if (!loaded.ok) throw new Error(loaded.detail);
  return loaded.definition;
}

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(`<!doctype html><html><body>${body}</body></html>`, { headers: { 'content-type': 'text/html', ...headers } });

export const fragment = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });

const redirect = (location: string, headers: Record<string, string> = {}) => new Response(null, { status: 302, headers: { location, ...headers } });

export const LOGIN_FORM = `<meta name="token" content="t0k3n"><b class="step">2</b>
<form id="search"><input name="q" value="x"></form>
<form id="login" action="/elsewhere.php"><input type="hidden" name="csrf" value="c5rf"><input name="username"><input name="password">
<input type="checkbox" name="remember" value="1" checked><input type="checkbox" name="public" value="1"></form>`;

type Call = { method: string; url: string; path: string; headers: Record<string, string>; body: string };

let people = 0;

export class PrivateSite {
  public readonly calls: Call[] = [];
  public readonly user = `member-${++people}`;
  public password = 'correct horse';
  public readonly sessions = new Set<string>();
  public loggedOutPage = (_path: string): Response => html(LOGIN_FORM);
  public membersPage = LANTERN_PAGE;
  public readonly membersAnswers = new Map<string, () => Response>();
  public loginForm = LOGIN_FORM;
  public keepsSessions = true;
  public refusal = (_sent: URLSearchParams): Response => html('<div class="error">Wrong name or password.</div>');
  public slots = Number.POSITIVE_INFINITY;
  public now = NOW;

  public get settings(): SiteSettings {
    return { username: this.user, password: this.password };
  }

  public indexer(settings: SiteSettings = this.settings, indexerId = this.user): EngineIndexer {
    return { indexerId, baseUrl: `${SITE}/`, settings };
  }

  public readonly deps: EngineDeps = {
    now: () => this.now,
    pace: () => async (send) => {
      if (this.slots <= 0) throw new PacedSkip();
      this.slots--;
      return await send();
    },
    fetch: async (url, init) => {
      const { pathname, search } = new URL(url);
      const headers = init.headers as Record<string, string>;
      const call = { method: init.method ?? 'GET', url, path: pathname, headers, body: typeof init.body === 'string' ? init.body : '' };
      this.calls.push(call);
      return this.answer(call, new URLSearchParams(call.body || search));
    },
  };

  public get logins(): Call[] {
    return this.calls.filter(({ path }) => path === '/takelogin.php');
  }

  public takeCalls(): string[] {
    return this.calls.splice(0).map(({ method, path }) => `${method} ${path}`);
  }

  private answer({ path, headers }: Call, sent: URLSearchParams): Response {
    if (path === '/login.php') return html(this.loginForm);
    if (path === '/takelogin.php') return this.takeLogin(sent);
    const isMember = (headers.cookie ?? '').split('; ').some((cookie) => this.sessions.has(cookie));
    if (!isMember) return this.loggedOutPage(path);
    const answer = this.membersAnswers.get(path);
    if (answer) return answer();
    if (path.startsWith('/get/')) return new Response(TORRENT, { headers: { 'content-type': 'application/x-bittorrent' } });
    return html(`<a href="/logout.php">Log out</a>${this.membersPage}`);
  }

  private takeLogin(sent: URLSearchParams): Response {
    if (sent.get('username') !== this.user || sent.get('password') !== this.password) return this.refusal(sent);
    const session = `sid=${randomUUID()}`;
    if (this.keepsSessions) this.sessions.add(session);
    return redirect('/', { 'set-cookie': `${session}; Path=/` });
  }
}

export { html, redirect };
