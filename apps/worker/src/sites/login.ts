// Ported from Prowlarr's
// src/NzbDrone.Core/Indexers/Definitions/Cardigann/CardigannRequestGenerator.cs
// (DoLogin, CheckForError, CheckIfLoginIsNeeded) at commit
// 46c468c443ff3ebb86fc99347d3a15885d41d1e1.
// Copyright (c) Team Prowlarr and contributors. Licensed under the GNU General
// Public License v3.0 (https://www.gnu.org/licenses/gpl-3.0.html).
// Modified: ported to TypeScript for omnarr; a form is only sent to the
// definition's own hosts, and a redirect to a login page counts as logged out.
import type { IndexerFailure } from '@omnarr/contracts';

import { type Definition, type LoginBlock, type SelectorBlock, yamlText } from './definition.ts';
import { decodeBytes } from './encoding.ts';
import { carriesSession, CookieJar, siteFailure, siteRequest, type SiteHttpOptions, type SiteRequest, type SiteResponse } from './http.ts';
import { htmlValue } from './parse.ts';
import { headersOf, queryString, resolve } from './request.ts';
import { type Dom, parseDom } from './selectors.ts';
import { applyTemplate, type Variables } from './template.ts';

export const LOGIN_METHODS: ReadonlySet<unknown> = new Set(['form', 'post', 'get', 'cookie']);

export type Site = {
  definition: Definition;
  siteLink: string;
  variables: Variables;
  now: number;
  http: Omit<SiteHttpOptions, 'jar'>;
};

export class SiteFailed extends Error {
  public constructor(public readonly failure: IndexerFailure) {
    super('the site failed');
  }
}

type Fields = [name: string, value: string][];
type Send = (request: SiteRequest) => Promise<SiteResponse>;
type LoginPage = { url: string; headers: Record<string, string>; inputs: Fields };

const withQuery = (url: string, query: Fields, encoding: string | undefined) =>
  query.length ? `${url}${url.includes('?') ? '&' : '?'}${queryString(query, encoding)}` : url;

function readPage<T>(url: string, read: () => T): T {
  try {
    return read();
  } catch {
    throw new SiteFailed(siteFailure('unexpectedPage', url));
  }
}

function selectedFields(blocks: Record<string, SelectorBlock> | undefined, dom: Dom, site: Site): Fields {
  return Object.entries(blocks ?? {}).flatMap(([name, block]): Fields => {
    const value = htmlValue(block, dom, dom.$('html'), site, !block.optional);
    return value === null ? [] : [[name, value]];
  });
}

function formFields(dom: Dom, selector: string): { action: string; fields: Fields } | undefined {
  const form = dom.$(selector).first();
  if (!form.length) return undefined;
  const sent = form.find('input[name]').not('[disabled], [type="checkbox" i]:not([checked]), [type="radio" i]:not([checked])');
  const fields = sent.toArray().map((input): Fields[number] => [dom.$(input).attr('name')!, dom.$(input).attr('value') ?? '']);
  return { action: form.attr('action') ?? '', fields };
}

function inputName(dom: Dom, selector: string): string {
  const name = dom.$(selector).first().attr('name');
  if (name === undefined) throw new Error('no such input');
  return name;
}

function filledForm(body: string, pageUrl: string, page: LoginPage, login: LoginBlock, site: Site): SiteRequest {
  const { definition, variables, http } = site;
  const dom = parseDom(body, false);
  const form = formFields(dom, login.form ?? 'form');
  if (!form) throw new Error('no login form');
  const inputs = page.inputs.map(([name, value]): Fields[number] => [login.selectors ? inputName(dom, name) : name, value]);
  const fields = new Map([...form.fields, ...inputs, ...selectedFields(login.selectorinputs, dom, site)]);
  const action = login.submitpath === undefined ? form.action : applyTemplate(login.submitpath, variables);
  const url = withQuery(resolve(action, pageUrl), selectedFields(login.getselectorinputs, dom, site), definition.encoding);
  if (!carriesSession(url, page.url, http.siteHosts)) throw new Error('the form leaves the site');
  return { url, method: 'POST', form: [...fields], headers: { ...page.headers, referer: page.url }, followRedirect: true };
}

async function submission(page: LoginPage, login: LoginBlock, site: Site, send: Send): Promise<SiteRequest> {
  const { definition, siteLink } = site;
  const headers = { ...page.headers, referer: siteLink };
  if (login.method === 'get') return { url: withQuery(page.url, page.inputs, definition.encoding), method: 'GET', headers, followRedirect: true };
  if (login.method === 'post') return { url: page.url, method: 'POST', form: page.inputs, headers, followRedirect: true };
  const landing = await send({ url: page.url, method: 'GET', headers, followRedirect: definition.followredirect === true });
  if (!landing.ok) throw new SiteFailed(landing.failure);
  return readPage(landing.url, () => filledForm(landing.body, landing.url, page, login, site));
}

function errorMessage(body: string, login: LoginBlock, site: Site): string | undefined {
  const dom = parseDom(body, false);
  for (const { selector, message } of login.error ?? []) {
    const found = dom.$(applyTemplate(selector, site.variables)).first();
    if (!found.length) continue;
    const worded = message && htmlValue(message, dom, dom.$('html'), site, false);
    return worded || found.text();
  }
  return undefined;
}

const isRefusal = ({ kind, httpStatus = 0 }: IndexerFailure) =>
  kind !== 'challenged' && kind !== 'rateLimited' && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408;

function refuseRejected(answer: SiteResponse, url: string, login: LoginBlock, site: Site): void {
  if (!answer.ok && !isRefusal(answer.failure)) throw new SiteFailed(answer.failure);
  const page = answer.ok ? answer.body : (answer.errorPage ?? '');
  const siteMessage = readPage(url, () => errorMessage(page, login, site));
  if (siteMessage !== undefined) throw new SiteFailed(siteFailure('authRejected', url, { siteMessage }));
  if (!answer.ok) throw new SiteFailed({ ...answer.failure, ...siteFailure('authRejected', url) });
}

const pageHeaders = ({ definition: { login, search }, variables }: Site) => headersOf(login?.headers ?? search.headers, variables);

export async function logIn(site: Site): Promise<CookieJar> {
  const jar = new CookieJar();
  const { definition, siteLink, variables, http } = site;
  const { login } = definition;
  if (!login) return jar;
  if (login.method === 'cookie') {
    jar.seed(siteLink, applyTemplate('{{ .Config.cookie }}', variables));
    return jar;
  }
  const page = readPage(siteLink, (): LoginPage => ({
    url: resolve(applyTemplate(login.path, variables), siteLink),
    headers: pageHeaders(site),
    inputs: Object.entries(login.inputs ?? {}).map(([name, value]) => [name, applyTemplate(yamlText(value ?? ''), variables)]),
  }));
  jar.seed(page.url, (login.cookies ?? []).join('; '));
  const send: Send = (request) => siteRequest(request, { ...http, jar });
  const request = await submission(page, login, site, send);
  refuseRejected(await send(request), request.url, login, site);
  return jar;
}

const LOGIN_PATH = /(?:^|[^a-z]|take|user)(?:log|sign)[-_]?[io]n(?![a-z])/i;
const LOGIN_WORD = /^(?:log|sign)[-_]?[io]n$/i;

function isLoginPage(address: string, { definition, siteLink, variables, http }: Site): boolean {
  const { host, pathname, searchParams } = new URL(address);
  if (!http.siteHosts.has(host)) return false;
  if (LOGIN_PATH.test(pathname) || [...searchParams.values()].some((value) => LOGIN_WORD.test(value))) return true;
  const path = definition.login?.path;
  const login = path === undefined ? null : URL.parse(applyTemplate(path, variables), siteLink);
  return login?.host === host && login.pathname === pathname && [...login.searchParams].every(([name, value]) => searchParams.get(name) === value);
}

const FRONT_PAGE = /^\/(?:index\.php)?$/i;

const isFrontPage = (address: string, { http }: Site): boolean => {
  const { host, pathname, search } = new URL(address);
  return http.siteHosts.has(host) && FRONT_PAGE.test(pathname) && !search;
};

const leadsToLogin = (redirectUrl: string, request: SiteRequest, site: Site): boolean =>
  isLoginPage(redirectUrl, site) || (isFrontPage(redirectUrl, site) && !isFrontPage(request.url, site));

export type SitePage = Extract<SiteResponse, { ok: true }>;
export type IsForMembers = (page: SitePage) => boolean;
export type Exchange = { request: SiteRequest; response: SiteResponse; jar: CookieJar; isForMembers: IsForMembers };

const WHOLE_PAGE = /<(?:html|body)\b/i;

const testPageUrl = (path: string | undefined, { siteLink, variables }: Site): string =>
  path === undefined ? siteLink : readPage(siteLink, () => resolve(applyTemplate(path, variables), siteLink));

async function testPagePasses(url: string, selector: string, jar: CookieJar, site: Site): Promise<boolean> {
  const page = await siteRequest({ url, method: 'GET', headers: pageHeaders(site), followRedirect: true }, { ...site.http, jar });
  if (page.ok) return parseDom(page.body, false).$(selector).length > 0;
  if (isRefusal(page.failure)) return false;
  throw new SiteFailed(page.failure);
}

async function failsLoginTest(page: SitePage, { request, jar, isForMembers }: Exchange, site: Site): Promise<boolean> {
  const { definition, http } = site;
  const test = definition.login?.test;
  const isHtml = !page.contentType || /html/i.test(page.contentType);
  if (!test?.selector || !isHtml || !http.siteHosts.has(new URL(page.url).host)) return false;
  const body = request.binary ? decodeBytes(page.bytes, definition.encoding) : page.body;
  if (parseDom(body, false).$(test.selector).length) return false;
  if (WHOLE_PAGE.test(body)) return true;
  return !isForMembers(page) && !(await testPagePasses(testPageUrl(test.path, site), test.selector, jar, site));
}

async function showsLoggedOut(exchange: Exchange, site: Site): Promise<boolean> {
  const { request, response } = exchange;
  if (!response.ok) return response.failure.httpStatus === 401 || (response.redirectUrl !== undefined && leadsToLogin(response.redirectUrl, request, site));
  return (response.url !== request.url && isLoginPage(response.url, site)) || (await failsLoginTest(response, exchange, site));
}

export async function loggedOutFailure(exchange: Exchange, site: Site): Promise<IndexerFailure | undefined> {
  if (!site.definition.login || !(await showsLoggedOut(exchange, site))) return undefined;
  const { request, response } = exchange;
  const httpStatus = response.ok ? response.status : response.failure.httpStatus;
  return siteFailure('authRejected', request.url, { httpStatus });
}
