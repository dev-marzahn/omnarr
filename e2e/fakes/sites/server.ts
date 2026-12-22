import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';

import { nyaaCatalogue, torrentCatalogue, type TorrentEntry } from '../torrent/catalogue.ts';
import { packageFiles } from './definitions.ts';
import { zipStored } from './zip.ts';

export type SitesRequest = { at: number; method: string; host: string; path: string; query: string; userAgent: string; cookie: string };

const ADDED = '2024-10-01 12:00:00';

/** The Star Site's torrents: episode 1 of Star Lantern, as the seed peer and web seed serve it. */
export const starTorrents = (): TorrentEntry[] => nyaaCatalogue().filter((entry) => entry.guid === 'sl-n-01');

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Every word of the query with letters must be in the title; numbers and episode marks are left to omnarr's parser. */
const matches = (title: string, q: string) =>
  q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => /^\p{L}{2,}$/u.test(word))
    .every((word) => title.toLowerCase().includes(word));

type Answer = { status: number; headers: Record<string, string>; body: string | Uint8Array };

const answer = (type: string, body: string | Uint8Array): Answer => ({ status: 200, headers: { 'content-type': type }, body });
const page = (body: string) => answer('text/html; charset=utf-8', `<!doctype html><html><body>${body}</body></html>`);
const torrentFile = ({ torrent }: TorrentEntry) => answer('application/x-bittorrent', torrent.bytes);
const DONE: Answer = { status: 204, headers: {}, body: '' };
const NOT_FOUND: Answer = { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };

type TorrentSite = { base: string; listings: string[]; menu: string; torrents: TorrentEntry[]; fileUrl: (entry: TorrentEntry, number: number) => string };

function listing({ base, menu, torrents }: TorrentSite, q: string): Answer {
  const rows = torrents.flatMap((entry, i) =>
    matches(entry.title, q)
      ? `<tr><td class="name"><a href="${base}/t/${i + 1}">${escape(entry.title)}</a></td><td class="size">1.4 GiB</td><td class="seeders">${entry.seeders}</td><td class="leechers">1</td><td class="added">${ADDED}</td></tr>`
      : [],
  );
  return page(`${menu}<table id="torrents"><thead><tr><th>Name</th></tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>`);
}

function torrentSiteAnswer(site: TorrentSite, { pathname, searchParams }: URL): Answer {
  const { base, listings, menu, torrents, fileUrl } = site;
  if (listings.includes(pathname)) return listing(site, searchParams.get('q') ?? '');
  const number = Number(/\/(\d+)(?:\.torrent)?$/.exec(pathname)?.[1]);
  const entry = torrents[number - 1];
  if (!entry) return NOT_FOUND;
  if (pathname === `${base}/t/${number}`)
    return page(`${menu}<h1>${escape(entry.title)}</h1><a class="download" href="${escape(fileUrl(entry, number))}">Download</a>`);
  return pathname === `${base}/dl/${number}.torrent` ? torrentFile(entry) : NOT_FOUND;
}

export const PRIVY_MEMBER = { username: 'harbourmaster', password: 'Tide&Lamp 42' };
const PRIVY_ON_SITE = 'hl-t-s01e01';
export const PRIVY_ON_FILE_HOST = 'hl-t-s01e02';
export const privyTorrents = (): TorrentEntry[] => torrentCatalogue().filter(({ guid }) => guid === PRIVY_ON_SITE || guid === PRIVY_ON_FILE_HOST);

const LOGIN_FORM = '<form id="login" action="/privy/takelogin" method="post"><input name="username"><input name="password" type="password"></form>';

type Visit = { url: URL; cookie: string; form: URLSearchParams };

function createPrivy(torrents: TorrentEntry[], filesOrigin: string) {
  const sessions = new Set<string>();
  let { password } = PRIVY_MEMBER;
  const site: TorrentSite = {
    base: '/privy',
    listings: ['/privy/browse'],
    menu: '<a class="logout" href="/privy/logout">Log out</a>',
    torrents,
    fileUrl: ({ guid }, number) => (guid === PRIVY_ON_FILE_HOST ? `${filesOrigin}/files/${guid}.torrent` : `/privy/dl/${number}.torrent`),
  };
  const logIn = (form: URLSearchParams): Answer => {
    const sent = { username: form.get('username') ?? '', password: form.get('password') ?? '' };
    if (sent.username !== PRIVY_MEMBER.username || sent.password !== password)
      return page(`${LOGIN_FORM}<div class="error">No member ${escape(sent.username)} has the password ${escape(sent.password)}.</div>`);
    const session = `sid=${randomUUID()}`;
    sessions.add(session);
    return { status: 302, headers: { location: '/privy/browse', 'set-cookie': `${session}; Path=/; HttpOnly` }, body: '' };
  };
  return {
    visit: ({ url, cookie, form }: Visit): Answer => {
      if (url.pathname === '/privy/takelogin') return logIn(form);
      const isMember = cookie.split('; ').some((pair) => sessions.has(pair));
      return isMember ? torrentSiteAnswer(site, url) : page(LOGIN_FORM);
    },
    endSessions: () => sessions.clear(),
    changePassword: (changed: string) => {
      password = changed;
      sessions.clear();
    },
  };
}

async function formOf(req: IncomingMessage): Promise<URLSearchParams> {
  req.setEncoding('utf8');
  let body = '';
  for await (const chunk of req) body += chunk;
  return new URLSearchParams(body);
}

export function createSitesFake({ origin, filesOrigin }: { origin: string; filesOrigin: string }): { server: Server; requests: SitesRequest[] } {
  const requests: SitesRequest[] = [];
  const star: TorrentSite = {
    base: '/star',
    listings: ['/star/latest', '/star/search'],
    menu: '',
    torrents: starTorrents(),
    fileUrl: (_entry, number) => `/star/dl/${number}.torrent`,
  };
  const membersTorrents = privyTorrents();
  const privy = createPrivy(membersTorrents, filesOrigin);

  const control = ({ pathname, searchParams }: URL): Answer => {
    if (pathname === '/_fake/requests') return answer('application/json', JSON.stringify(requests));
    if (pathname === '/_fake/privy/endSessions') privy.endSessions();
    else if (pathname === '/_fake/privy/changePassword') privy.changePassword(searchParams.get('to') ?? '');
    else return NOT_FOUND;
    return DONE;
  };
  const visit = (visited: Visit): Answer => {
    const { pathname } = visited.url;
    if (pathname === '/12/package.zip') return answer('application/zip', zipStored(packageFiles(origin)));
    if (pathname.startsWith('/privy/')) return privy.visit(visited);
    const onFileHost = membersTorrents.find(({ guid }) => pathname === `/files/${guid}.torrent`);
    return onFileHost ? torrentFile(onFileHost) : torrentSiteAnswer(star, visited.url);
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', origin);
    const { cookie = '', host = '', 'user-agent': userAgent = '' } = req.headers;
    const isControl = url.pathname.startsWith('/_fake/');
    if (!isControl)
      requests.push({ at: Date.now(), method: req.method ?? 'GET', host, path: url.pathname, query: url.searchParams.toString(), userAgent, cookie });
    const { status, headers, body } = isControl ? control(url) : visit({ url, cookie, form: await formOf(req) });
    res.writeHead(status, headers);
    res.end(body);
  });
  return { server, requests };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.SITES_FAKE_PORT ?? 4160);
  const origin = process.env.SITES_ORIGIN ?? `http://127.0.0.1:${port}`;
  const filesOrigin = process.env.SITES_FILES_ORIGIN ?? `http://localhost:${port}`;
  createSitesFake({ origin, filesOrigin }).server.listen(port, () => console.log(`Definitions server, Star Site and Privy on :${port}`));
}
