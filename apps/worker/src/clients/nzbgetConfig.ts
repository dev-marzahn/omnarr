// The options the platform owns in NZBGet's configuration. NZBGet's
// `saveconfig` writes the whole file, so the adapter reads the file with
// `loadconfig`, replaces these options, drops every server past the main one
// and the backups (Server2.* and higher without backups) and every
// Category3.* and higher, leaves all other options as NZBGet has them,
// and saves only when something changed. `ControlUsername` and
// `ControlPassword` belong to the setup container: they are written back
// as read.
import type { UsenetServer } from '@omnarr/contracts';

/** One entry of `loadconfig` and `saveconfig`. */
export type NzbgetOption = { Name: string; Value: string };

/** The CA bundle of the pinned image (`nzbgetcom/nzbget:v26.3`), as its own config template sets it. */
export const NZBGET_CERT_STORE = '/app/nzbget/cacert.pem';

/** The main server, and the backup servers at level 1; without backups, one provider. */
export type NzbgetDesired = { server: UsenetServer; backupServers?: UsenetServer[] };

export type ServerId = number;

const MAIN_SERVER: ServerId = 1;

type DesiredServer = { id: ServerId; server: UsenetServer };

export const nzbgetServers = ({ server, backupServers = [] }: NzbgetDesired): DesiredServer[] =>
  [server, ...backupServers].map((entry, index) => ({ id: MAIN_SERVER + index, server: entry }));

type NamedServer = DesiredServer & { name: string };

type RunningServer = NamedServer & { active: boolean; level: number };

function runningServers(named: NamedServer[], paused: ReadonlySet<ServerId>): RunningServer[] {
  const servers = named.map((entry) => ({ ...entry, active: !paused.has(entry.id), level: entry.server.level }));
  if (paused.size === 0) return servers;
  const activeLevels = [...new Set(servers.filter(({ active }) => active).map(({ level }) => level))].sort((a, b) => a - b);
  return servers.map((entry) => (entry.active ? { ...entry, level: activeLevels.indexOf(entry.level) } : entry));
}

function serverOptions({ id, server, name, active, level }: RunningServer): [string, string][] {
  const key = (option: string) => `Server${id}.${option}`;
  const isMain = id === MAIN_SERVER;
  const standsInForMain = !isMain && level === 0;
  return [
    [key('Active'), active ? 'yes' : 'no'],
    [key('Name'), name],
    [key('Level'), String(level)],
    ...(isMain ? [] : [[key('Optional'), standsInForMain ? 'no' : 'yes'] as [string, string]]),
    [key('Group'), '0'],
    [key('Host'), server.host],
    [key('Port'), String(server.port)],
    [key('Encryption'), server.ssl ? 'yes' : 'no'],
    [key('CertVerification'), 'strict'],
    [key('Username'), server.username],
    [key('Password'), server.password],
    [key('Connections'), String(server.connections)],
    [key('Retention'), '0'],
  ];
}

function owned(servers: RunningServer[]): [string, string][] {
  return [
    // Paths: completed downloads land in completed/<category>/<name>.
    ['MainDir', '/data/downloads/usenet'],
    ['DestDir', '${MainDir}/completed'],
    ['InterDir', '${MainDir}/intermediate'],
    ['NzbDir', '${MainDir}/nzb'],
    ['QueueDir', '${MainDir}/queue'],
    ['TempDir', '${MainDir}/tmp'],
    ['LockFile', '/config/nzbget.lock'],
    ['LogFile', '/config/nzbget.log'],
    // The pinned image's template, as its own nzbget.conf sets it; without it NZBGet logs
    // "Could not read configuration templates" at every start.
    ['ConfigTemplate', '${AppDir}/webui/nzbget.conf.template'],
    ['CertStore', NZBGET_CERT_STORE],
    // Built-in `no` leaves certificate checks off even with a CertStore.
    ['CertCheck', 'yes'],
    ['Category1.Name', 'platform-series'],
    ['Category1.DestDir', ''],
    ['Category2.Name', 'platform-movies'],
    ['Category2.DestDir', ''],
    ['AppendCategoryDir', 'yes'],
    ...servers.flatMap(serverOptions),
    // Post-processing: par repair and unpack, no scripts.
    ['HealthCheck', 'delete'],
    ['ParCheck', 'auto'],
    ['ParRepair', 'yes'],
    ['ParRename', 'yes'],
    ['RarRename', 'yes'],
    ['DirectRename', 'yes'],
    ['Unpack', 'yes'],
    ['UnpackCleanupDisk', 'yes'],
    ['Extensions', ''],
    // Built-in `no` makes an apply's reload fetch the current file's finished articles again.
    ['ContinuePartial', 'yes'],
    // The platform decides what to grab (DupeMode FORCE at append) and removes its own history entries.
    ['DupeCheck', 'no'],
    ['KeepHistory', '30'],
    // Built-in `no` keeps every NZB's `.queued` copy in NzbDir; `yes` deletes it once the entry leaves the
    // queue and history, which the platform's `HistoryFinalDelete` does.
    ['NzbCleanupDisk', 'yes'],
    ['ControlIP', '0.0.0.0'],
    ['ControlPort', '6789'],
    ['SecureControl', 'no'],
    ['AuthorizedIP', ''],
    ['FormAuth', 'no'],
    ['UpdateCheck', 'none'],
  ];
}

const SERVER = /^Server(\d+)\./;
const CATEGORY = /^Category(\d+)\./;

type CurrentServer = { id: ServerId; name: string; host: string; port: string; username: string };

function currentServers(current: NzbgetOption[]): CurrentServer[] {
  const values = new Map(current.map(({ Name, Value }) => [Name, Value]));
  const ids = new Set(current.flatMap(({ Name }) => SERVER.exec(Name)?.[1] ?? []).map(Number));
  const read = (id: ServerId, option: string) => values.get(`Server${id}.${option}`) ?? '';
  return [...ids].map((id) => ({ id, name: read(id, 'Name'), host: read(id, 'Host'), port: read(id, 'Port'), username: read(id, 'Username') }));
}

type IsSameServer = (current: CurrentServer, desired: DesiredServer) => boolean;

const equalIgnoringCase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const sameId: IsSameServer = (current, { id }) => current.id === id;
const sameHost: IsSameServer = (current, { server }) => equalIgnoringCase(current.host, server.host);
const samePort: IsSameServer = (current, { server }) => current.port === String(server.port);
const sameUsername: IsSameServer = (current, { server }) => equalIgnoringCase(current.username, server.username);

const allOf =
  (...checks: IsSameServer[]): IsSameServer =>
  (current, desired) =>
    checks.every((isSame) => isSame(current, desired));

const CLOSEST_MATCH_FIRST: IsSameServer[] = [allOf(sameHost, sameUsername), sameHost].flatMap((sameServer) => [
  allOf(sameServer, samePort, sameId),
  allOf(sameServer, samePort),
  allOf(sameServer, sameId),
  sameServer,
]);

export function matchCurrentServers(current: NzbgetOption[], desired: NzbgetDesired): Map<ServerId, CurrentServer> {
  const unclaimed = new Set(currentServers(current));
  const matched = new Map<ServerId, CurrentServer>();
  for (const isSameServer of CLOSEST_MATCH_FIRST) {
    for (const server of nzbgetServers(desired)) {
      if (matched.has(server.id)) continue;
      const match = [...unclaimed].find((candidate) => isSameServer(candidate, server));
      if (!match) continue;
      matched.set(server.id, match);
      unclaimed.delete(match);
    }
  }
  return matched;
}

function unusedName(used: ReadonlySet<string>): string {
  if (!used.has('provider')) return 'provider';
  let backup = 1;
  while (used.has(`backup-${backup}`)) backup += 1;
  return `backup-${backup}`;
}

function withNamesThatKeepTraffic(current: NzbgetOption[], desired: NzbgetDesired): NamedServer[] {
  const matched = matchCurrentServers(current, desired);
  const used = new Set([...matched.values()].map(({ name }) => name));
  return nzbgetServers(desired).map((entry) => {
    const name = matched.get(entry.id)?.name || unusedName(used);
    used.add(name);
    return { ...entry, name };
  });
}

/** A server past the main one and the backups, or Category3.* and higher: the platform has only its two categories. */
function dropped(name: string, servers: number): boolean {
  const server = SERVER.exec(name);
  if (server) return Number(server[1]) > servers;
  const category = CATEGORY.exec(name);
  return category !== null && Number(category[1]) > 2;
}

export function mergeOwnedOptions(
  current: NzbgetOption[],
  desired: NzbgetDesired,
  paused: ReadonlySet<ServerId>,
): { options: NzbgetOption[]; changed: boolean } {
  const wanted = new Map(owned(runningServers(withNamesThatKeepTraffic(current, desired), paused)));
  const servers = 1 + (desired.backupServers?.length ?? 0);
  const seen = new Set<string>();
  let changed = false;
  const options: NzbgetOption[] = [];
  for (const option of current) {
    if (dropped(option.Name, servers)) {
      changed = true;
      continue;
    }
    const value = wanted.get(option.Name);
    if (value === undefined) {
      options.push(option);
      continue;
    }
    seen.add(option.Name);
    if (option.Value !== value) changed = true;
    options.push({ Name: option.Name, Value: value });
  }
  for (const [Name, Value] of wanted) {
    if (seen.has(Name)) continue;
    changed = true;
    options.push({ Name, Value });
  }
  return { options, changed };
}
