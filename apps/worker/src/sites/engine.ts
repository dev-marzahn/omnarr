import type { IndexerFailure, IndexerItem, IndexerPage, IndexerRequest, IndexerResult, IndexerTestResult, SiteSettings } from '@omnarr/contracts';

import { buildCaps } from './caps.ts';
import { type Definition, definitionHosts, loadDefinition, siteLinkOf } from './definition.ts';
import { type Downloaded, runDownload } from './download.ts';
import { PacedSkip, SITE_TIMEOUT_MS, type SiteFetch, siteFailure, siteUserAgent, TEST_TIMEOUT_MS } from './http.ts';
import { type Site, SiteFailed, type SitePage } from './login.ts';
import type { SitePace } from './pacing.ts';
import { andMatch, parseResponse, type Release, toItem } from './parse.ts';
import { redactFailure } from './redact.ts';
import { baseVariables, searchRequests } from './request.ts';
import { SiteClient } from './session.ts';

/** A definition indexer as the engine runs it (`sites.config`). */
export type EngineIndexer = { indexerId: string; baseUrl: string; settings: SiteSettings };

export type EngineDeps = {
  fetch: SiteFetch;
  pace: SitePace;
  now?: () => number;
  signal?: AbortSignal;
  /** Called once per indexer whose stored base URL is a legacy link: it runs as `links[0]`, and the rewrite is logged once. */
  onLegacyLink?: (indexerId: string, from: string, to: string) => void;
};

const definitions = new Map<string, Definition>();

/** The definition for a file, loaded once per hash. Throws when it doesn't load (the support check passed it, so it should). */
export function definitionFor(sha256: string, yaml: string): Definition {
  const cached = definitions.get(sha256);
  if (cached) return cached;
  const loaded = loadDefinition(yaml);
  if (!loaded.ok) throw new Error(`the definition doesn't load: ${loaded.reason}`);
  if (definitions.size > 200) definitions.clear();
  definitions.set(sha256, loaded.definition);
  return loaded.definition;
}

const legacyLogged = new Set<string>();

const secretsOf = (definition: Definition, settings: SiteSettings): string[] =>
  definition.settings
    .filter(({ type }) => type === 'text' || type === 'password')
    .map(({ name }) => settings[name])
    .filter((value) => typeof value === 'string')
    .filter((value) => value.trim() !== '');

const userAgentOf = (definition: Definition, { useragent }: SiteSettings): string =>
  definition.settings.some(({ name }) => name === 'useragent') && typeof useragent === 'string' ? useragent.trim() || siteUserAgent() : siteUserAgent();

type Connection = { indexer: EngineIndexer; site: Site; client: SiteClient };

function connect(indexer: EngineIndexer, definition: Definition, deps: EngineDeps, timeoutMs: number): Connection {
  const siteLink = siteLinkOf(definition, indexer.baseUrl);
  if (siteLink !== indexer.baseUrl && !legacyLogged.has(indexer.indexerId)) {
    legacyLogged.add(indexer.indexerId);
    deps.onLegacyLink?.(indexer.indexerId, indexer.baseUrl, siteLink);
  }
  const now = deps.now?.() ?? Date.now();
  const variables = baseVariables(definition, siteLink, indexer.settings, now);
  const site: Site = {
    definition,
    siteLink,
    now,
    variables,
    http: {
      fetch: deps.fetch,
      pace: deps.pace(indexer.indexerId, definition.requestDelay),
      siteHosts: definitionHosts(definition, variables),
      secrets: secretsOf(definition, indexer.settings),
      userAgent: userAgentOf(definition, indexer.settings),
      encoding: definition.encoding,
      timeoutMs,
      ...(deps.signal ? { signal: deps.signal } : {}),
    },
  };
  return { indexer, site, client: new SiteClient(site, indexer.indexerId, indexer.settings) };
}

type Failed = { ok: false; failure: IndexerFailure };
type Ended<T> = ({ ok: true } & T) | Failed | { ok: false; skipped: 'paced' };

async function ended<T>({ site: { http } }: Connection, work: () => Promise<({ ok: true } & T) | Failed>): Promise<Ended<T>> {
  const failed = (failure: IndexerFailure): Failed => ({ ok: false, failure: redactFailure(failure, http.secrets, http.encoding) });
  try {
    const outcome = await work();
    return outcome.ok ? outcome : failed(outcome.failure);
  } catch (error) {
    if (error instanceof PacedSkip) return { ok: false, skipped: 'paced' };
    if (error instanceof SiteFailed) return failed(error.failure);
    throw error;
  }
}

type Found = { items: IndexerItem[] };

async function run({ indexer, site, client }: Connection, request: IndexerRequest | undefined): Promise<({ ok: true } & Found) | Failed> {
  const { definition, siteLink, now } = site;
  const planned = searchRequests(definition, { siteLink, settings: indexer.settings, ...(request ? { request } : {}), now });
  let releases: Release[] = [];
  let lastUrl = siteLink;
  for (const { request: siteReq, path, variables } of planned) {
    lastUrl = siteReq.url;
    const parse = ({ body, url }: SitePage) => parseResponse(body, { definition, path, requestUrl: url, variables, now });
    const hasReleases = (page: SitePage) => {
      const parsed = parse(page);
      return parsed.ok && parsed.releases.length > 0;
    };
    const response = await client.send(siteReq, hasReleases);
    if (!response.ok) return response;
    const parsed = parse(response);
    if (!parsed.ok) return { ok: false, failure: siteFailure('unexpectedPage', siteReq.url) };
    releases.push(...parsed.releases);
  }
  const keywords = (planned[0]?.variables['.Keywords'] as string | null | undefined) ?? '';
  if (!keywords.trim() && releases.length === 0) return { ok: false, failure: siteFailure('unexpectedPage', lastUrl) };
  if (definition.search.rows.filters?.some((filter) => filter.name === 'andmatch')) {
    const ids = request?.ids ?? {};
    releases = andMatch(releases, request?.q, !!(ids.imdbid || ids.tvdbid || ids.tmdbid));
  }
  const mapped = releases.flatMap((release) => toItem(release, { isPrivate: definition.type !== 'public', now }) ?? []);
  // Several torrents behind one details page (a movie's qualities) keep the page and add their own hash or link.
  const shared = new Map<string, number>();
  for (const item of mapped) shared.set(item.guid, (shared.get(item.guid) ?? 0) + 1);
  const seen = new Set<string>();
  const items: IndexerItem[] = [];
  for (const item of mapped) {
    const guid = (shared.get(item.guid) ?? 0) > 1 ? `${item.guid}#${item.torrent?.infoHash ?? item.downloadUrl}` : item.guid;
    if (seen.has(guid)) continue;
    seen.add(guid);
    items.push({ ...item, guid });
  }
  return { ok: true, items };
}

const asResult = (outcome: Ended<Found>, offset: number): IndexerResult<IndexerPage> =>
  outcome.ok ? { ok: true, value: { items: outcome.items, offset } } : outcome;

/** One search request, as the indexer adapter makes it.Paging isn't done by sites: the relay answers offsets past 0 itself. */
export async function search(indexer: EngineIndexer, definition: Definition, request: IndexerRequest, deps: EngineDeps): Promise<IndexerResult<IndexerPage>> {
  const connection = connect(indexer, definition, deps, SITE_TIMEOUT_MS);
  return asResult(await ended(connection, () => run(connection, request)), request.offset);
}

/** RSS: the search with no keywords, as Prowlarr runs it. */
export async function rss(indexer: EngineIndexer, definition: Definition, deps: EngineDeps): Promise<IndexerResult<IndexerPage>> {
  const connection = connect(indexer, definition, deps, SITE_TIMEOUT_MS);
  connection.client.allowLogin();
  return asResult(await ended(connection, () => run(connection, undefined)), 0);
}

/** "Test connection":the RSS search, which must find rows that parse. */
export async function test(indexer: EngineIndexer, definition: Definition, deps: EngineDeps): Promise<IndexerTestResult> {
  const started = deps.now?.() ?? Date.now();
  const connection = connect(indexer, definition, deps, TEST_TIMEOUT_MS);
  const outcome = await ended(connection, async () => {
    await connection.client.signInForTest();
    return await run(connection, undefined);
  });
  const caps = buildCaps(definition, started);
  const base = { kind: 'definition' as const, searchModes: caps.searchModes, categories: caps.categories, latencyMs: (deps.now?.() ?? Date.now()) - started };
  if (outcome.ok) return { ok: true, ...base };
  if ('skipped' in outcome) return { ok: false, ...base, skipped: 'paced' };
  const { code: _code, retryAfter: _retryAfter, apiLimits: _apiLimits, ...failure } = outcome.failure;
  return { ok: false, ...base, failure };
}

/** A grab's `siteUrl`: the torrent's bytes or a magnet. */
export async function download(indexer: EngineIndexer, definition: Definition, url: string, deps: EngineDeps): Promise<Ended<{ value: Downloaded }>> {
  const connection = connect(indexer, definition, deps, SITE_TIMEOUT_MS);
  return await ended<{ value: Downloaded }>(connection, () => runDownload(url, connection.site, connection.client));
}
