// The engine's HTTP: every site request takes a pacing slot
// first (`worker.reservePacing`), sends the omnarr User-Agent, keeps the
// indexer's cookies in memory, decodes the body in the site's encoding, and
// follows redirects only where the definition says `followredirect`. Failures
// are the indexer failure kinds, plus `challenged`; they name the host and the URL's
// path, never its query or the page's text.
import { indexerFailureCode, type IndexerFailure, type IndexerFailureKind, type SiteChallenge } from '@omnarr/contracts';

import { fetchableUrl, MAX_REDIRECTS } from '../release/fetch.ts';
import { decodeBytes, encodeText } from './encoding.ts';

export type SiteFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A request as the engine builds it. `form` is a POST's body, encoded in the site's encoding. */
export type SiteRequest = {
  url: string;
  method: 'GET' | 'POST';
  form?: [string, string][];
  headers?: Record<string, string>;
  followRedirect?: boolean;
  /** A grab's .torrent: the body is returned as bytes. */
  binary?: boolean;
};

export type SiteResponse =
  | { ok: true; status: number; url: string; body: string; bytes: Uint8Array; contentType: string }
  | { ok: false; failure: IndexerFailure; redirectUrl?: string };

export type Pace = <T>(send: () => Promise<T>) => Promise<T>;

/** The pacing slot was refused: no request was sent. */
export class PacedSkip extends Error {
  public constructor() {
    super('paced');
  }
}

export const SITE_TIMEOUT_MS = 30_000;
export const TEST_TIMEOUT_MS = 10_000;

export const siteUserAgent = () => `omnarr/${process.env.OMNARR_VERSION || '0.0.0-dev'}`;

const CHALLENGE_TITLES: Record<string, SiteChallenge> = { 'just a moment...': 'cloudflare', 'attention required!': 'cloudflare', 'ddos-guard': 'ddosGuard' };

/** A site's browser check, as Prowlarr's CloudFlareDetectionService detects it. */
export function challengeOf(status: number, server: string | null, body: string): SiteChallenge | undefined {
  if (status !== 403 && status !== 503) return undefined;
  const name = server?.trim().toLowerCase();
  if (name === 'cloudflare') return 'cloudflare';
  if (name === 'ddos-guard') return 'ddosGuard';
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.trim().toLowerCase();
  return (title === undefined ? undefined : CHALLENGE_TITLES[title]) ?? (body.includes('error code: 1020') ? 'cloudflare' : undefined);
}

export const where = (url: string): { host: string; path: string } => {
  try {
    const parsed = new URL(url);
    return { host: parsed.host, path: parsed.pathname };
  } catch {
    return { host: 'invalid', path: '' };
  }
};

export const siteFailure = (kind: IndexerFailureKind, url: string, extra: Partial<IndexerFailure> = {}): IndexerFailure => ({
  kind,
  code: indexerFailureCode(kind),
  ...extra,
  ...where(url),
});

function statusKind(status: number): IndexerFailureKind {
  if (status === 429) return 'rateLimited';
  if (status === 401 || status === 403) return 'authRejected';
  return 'httpError';
}

type Cookie = { value: string; expiresAt: number };

const NEVER = Number.POSITIVE_INFINITY;

const cookiePairs = (header: string): [name: string, value: string][] =>
  header.split(';').flatMap((pair) => {
    const eq = pair.indexOf('=');
    const name = pair.slice(0, Math.max(eq, 0)).trim();
    return name ? [[name, pair.slice(eq + 1).trim()]] : [];
  });

function expiryOf(attributes: string, now: number): number {
  const values = new Map(cookiePairs(attributes).map(([name, value]) => [name.toLowerCase(), value]));
  const maxAge = values.get('max-age');
  if (maxAge !== undefined && /^-?\d+$/.test(maxAge)) return now + Number(maxAge) * 1000;
  const expires = Date.parse(values.get('expires') ?? '');
  return Number.isNaN(expires) ? NEVER : expires;
}

/** One indexer's cookies, by host, kept in memory for the worker's life. */
export class CookieJar {
  private readonly byHost = new Map<string, Map<string, Cookie>>();

  public pairs(url: string): [name: string, value: string][] {
    return [...this.liveCookies(url)].map(([name, { value }]) => [name, value]);
  }

  public seed(url: string, cookieHeader: string): void {
    const cookies = this.liveCookies(url);
    for (const [name, value] of cookiePairs(cookieHeader)) cookies.set(name, { value, expiresAt: NEVER });
  }

  public store(url: string, response: Response): void {
    const now = Date.now();
    const cookies = this.liveCookies(url);
    for (const line of response.headers.getSetCookie()) {
      const [pair = '', attributes = ''] = line.split(/;(.*)/s);
      const expiresAt = expiryOf(attributes, now);
      for (const [name, value] of cookiePairs(pair)) {
        if (expiresAt > now) cookies.set(name, { value, expiresAt });
        else cookies.delete(name);
      }
    }
  }

  private liveCookies(url: string): Map<string, Cookie> {
    const { host } = new URL(url);
    let cookies = this.byHost.get(host);
    if (!cookies) this.byHost.set(host, (cookies = new Map()));
    const now = Date.now();
    for (const [name, { expiresAt }] of cookies) if (expiresAt <= now) cookies.delete(name);
    return cookies;
  }
}

export type SiteHttpOptions = {
  fetch: SiteFetch;
  pace: Pace;
  jar: CookieJar;
  siteHosts: ReadonlySet<string>;
  secrets: readonly string[];
  encoding: string | undefined;
  timeoutMs: number;
  signal?: AbortSignal;
};

const formBody = (form: [string, string][], encoding: string | undefined) =>
  form.map(([name, value]) => `${percent(name, encoding)}=${percent(value, encoding)}`).join('&');

const percent = (text: string, encoding: string | undefined) =>
  [...encodeText(text, encoding)]
    .map((byte) =>
      /[A-Za-z0-9\-_.!*()]/.test(String.fromCharCode(byte))
        ? String.fromCharCode(byte)
        : byte === 0x20
          ? '+'
          : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`,
    )
    .join('');

type Hop = { url: string; method: SiteRequest['method'] };

function carriesSession(url: string, startUrl: string, siteHosts: ReadonlySet<string>): boolean {
  const { host, protocol } = new URL(url);
  const losesEncryption = protocol === 'http:' && new URL(startUrl).protocol === 'https:';
  return siteHosts.has(host) && !losesEncryption;
}

function headersFor({ url, method }: Hop, request: SiteRequest, { jar, siteHosts, secrets }: SiteHttpOptions): Record<string, string> {
  const own = lowerKeys(request.headers ?? {});
  const userAgent = { 'user-agent': siteUserAgent() };
  const contentType: Record<string, string> = method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {};
  if (!carriesSession(url, request.url, siteHosts)) {
    const harmless = Object.entries(own).filter(([name, value]) => name !== 'cookie' && !secrets.some((secret) => value.includes(secret)));
    return { ...userAgent, ...Object.fromEntries(harmless), ...contentType };
  }
  const cookies = new Map([...cookiePairs(own.cookie ?? ''), ...jar.pairs(url)]);
  const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  return { ...userAgent, ...own, ...(cookie ? { cookie } : {}), ...contentType };
}

const isRedirect = ({ status }: Response) => status >= 300 && status < 400;

function redirectOf(response: Response, from: string): URL | undefined {
  const location = response.headers.get('location');
  return isRedirect(response) && location !== null ? (URL.parse(location, from) ?? undefined) : undefined;
}

function nextHop({ href }: URL, status: number, { method }: Hop, startUrl: string, siteHosts: ReadonlySet<string>): Hop | undefined {
  if (!fetchableUrl(href)) return undefined;
  const resendsForm = method === 'POST' && (status === 307 || status === 308);
  if (resendsForm && !carriesSession(href, startUrl, siteHosts)) return undefined;
  return { url: href, method: resendsForm ? 'POST' : 'GET' };
}

type LastHop = { response: Response; url: string; redirect: URL | undefined };

async function sendThroughRedirects(request: SiteRequest, options: SiteHttpOptions): Promise<LastHop> {
  const signal = AbortSignal.any([AbortSignal.timeout(options.timeoutMs), ...(options.signal ? [options.signal] : [])]);
  const { jar, siteHosts } = options;
  const body = formBody(request.form ?? [], options.encoding);
  let hop: Hop = { url: request.url, method: request.method };
  for (let followed = 0; ; followed++) {
    const response = await options.fetch(hop.url, {
      method: hop.method,
      headers: headersFor(hop, request, options),
      ...(hop.method === 'POST' ? { body } : {}),
      redirect: 'manual',
      signal,
    });
    if (siteHosts.has(new URL(hop.url).host)) jar.store(hop.url, response);
    const redirect = redirectOf(response, hop.url);
    const mayFollow = request.followRedirect && followed < MAX_REDIRECTS;
    const next = mayFollow && redirect ? nextHop(redirect, response.status, hop, request.url, siteHosts) : undefined;
    if (!next) return { response, url: hop.url, redirect };
    await response.body?.cancel().catch(() => undefined);
    hop = next;
  }
}

/** Sends one paced request. Throws PacedSkip when the slot was refused. */
export async function siteRequest(request: SiteRequest, options: SiteHttpOptions): Promise<SiteResponse> {
  const outcome = await options.pace(async (): Promise<({ ok: true } & LastHop) | { ok: false; failure: IndexerFailure }> => {
    try {
      return { ok: true, ...(await sendThroughRedirects(request, options)) };
    } catch (error) {
      const name = error instanceof Error || error instanceof DOMException ? error.name : '';
      return { ok: false, failure: siteFailure(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable', request.url) };
    }
  });
  if (!outcome.ok) return outcome;
  const { response, url, redirect } = outcome;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    return { ok: false, failure: siteFailure('timeout', request.url) };
  }
  const text = request.binary && response.ok ? '' : decodeBytes(bytes, options.encoding);
  if (isRedirect(response)) {
    return {
      ok: false,
      failure: siteFailure('httpError', request.url, { httpStatus: response.status, ...(redirect?.host ? { redirectHost: redirect.host } : {}) }),
      ...(redirect ? { redirectUrl: redirect.href } : {}),
    };
  }
  if (!response.ok) {
    const challenge = challengeOf(response.status, response.headers.get('server'), text);
    if (challenge) return { ok: false, failure: siteFailure('challenged', request.url, { httpStatus: response.status, challenge }) };
    const kind = statusKind(response.status);
    const retryAfter = response.headers.get('retry-after') ?? undefined;
    return {
      ok: false,
      failure: siteFailure(kind, request.url, { httpStatus: response.status, ...(kind === 'rateLimited' && retryAfter ? { retryAfter } : {}) }),
    };
  }
  return { ok: true, status: response.status, url, body: text, bytes, contentType: response.headers.get('content-type') ?? '' };
}

const lowerKeys = (headers: Record<string, string>) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
