// The Jellyfin adapter: the PlaybackTarget calls, plus
// the setup and the password push only the worker makes. It talks to
// Jellyfin 12.4 with `Authorization: MediaBrowser …` only, since 12.x rejects
// the legacy headers. The API key comes from the backend's
// connection, read on every call.
import {
  type ActivePlay,
  type OmnarrBrandingClaim,
  DEFAULT_LIMITS,
  type JellyfinConnection,
  type JobResult,
  type Limits,
  type MaintenancePayload,
  type SetupStep,
  type SetupStepState,
} from '@omnarr/contracts';

import { JobFailure } from '../runtime/lease.ts';
import type { PlaybackTarget } from '../targets/playbackTarget.ts';
import { omnarrBranding, planBranding } from './branding.ts';
import { playMethod, type TranscodingInfo, transcodeReasons } from './reasons.ts';

export type SetupPayload = Extract<MaintenancePayload, { action: 'setupJellyfin' }>;
export type SetupResult = Extract<JobResult, { class: 'maintenance'; action: 'setupJellyfin' }>;

export type JellyfinOptions = {
  /** The compose service address, `http://jellyfin:8096`. */
  url: string;
  /** The worker session's latest `jellyfin.setup.connection` value. */
  connection: () => JellyfinConnection | null;
  /** Per call; 30 s by default. */
  timeoutMs?: number;
  /** Injectable for the tests, as the clock below. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  /** The platform's version, in the setup sign-in's `Version`. */
  platformVersion?: string;
  /** `jellyfinReachableMs`, `publishWaitMs` and `publishPollMs`; the e2e lowers the first (`OMNARR_TEST_LIMITS`). */
  limits?: Limits;
};

export interface JellyfinClient extends PlaybackTarget {
  /** `maintenance.setupJellyfin`: each step looks at Jellyfin before it acts, and reports through `onStep`. */
  setup(payload: SetupPayload, onStep: (step: SetupStep, state: 'done') => void, signal: AbortSignal): Promise<SetupResult>;
  /** `maintenance.pushJellyfinPassword`. */
  pushPassword(username: string, newPassword: string, signal: AbortSignal): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

type Method = 'GET' | 'POST' | 'DELETE';

/** How one call's failure is classed; the caller adds the setup step or the publish reason. */
class CallError extends Error {
  public constructor(
    public readonly status: number | undefined,
    public readonly detail: string,
  ) {
    super(detail);
  }
}

export function jellyfinClient(options: JellyfinOptions): JellyfinClient {
  const base = options.url.replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep = options.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  const limits = options.limits ?? DEFAULT_LIMITS;
  const setupClient = `MediaBrowser Client="omnarr", Device="omnarr", DeviceId="omnarr-setup", Version="${options.platformVersion ?? '0'}"`;
  const tokenAuth = (token: string) => `MediaBrowser Token="${token}"`;

  /**
   * One call. A failure is a CallError whose detail names Jellyfin, the method
   * and the endpoint path, never the URL, a key or Jellyfin's own text. A
   * cancelled job's abort passes through.
   */
  async function call(
    method: Method,
    path: string,
    { query, authorization, body, signal }: { query?: Record<string, string>; authorization?: string; body?: unknown; signal: AbortSignal },
  ): Promise<Response> {
    const where = `(${method} ${path.replace(/\/[0-9a-f]{32}(?=\/|$)/g, '/<id>')})`;
    let response: Response;
    try {
      response = await fetch(`${base}${path}${query ? `?${new URLSearchParams(query)}` : ''}`, {
        method,
        headers: { ...(authorization ? { Authorization: authorization } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new CallError(undefined, timedOut ? `Jellyfin did not answer in time ${where}.` : `Jellyfin did not answer ${where}.`);
    }
    if (response.status === 401 || response.status === 403) throw new CallError(response.status, `Jellyfin refused the credentials ${where}.`);
    if (!response.ok) throw new CallError(response.status, `Jellyfin answered HTTP ${response.status} ${where}.`);
    return response;
  }

  const readJson = async <T>(response: Response, where: string): Promise<T> =>
    (await response.json().catch(() => {
      throw new CallError(response.status, `Jellyfin sent an answer that is not JSON (${where}).`);
    })) as T;

  const getJson = async <T>(path: string, options: { authorization: string; query?: Record<string, string>; signal: AbortSignal }): Promise<T> =>
    readJson<T>(await call('GET', path, options), `GET ${path}`);

  // ---- setup ----

  /** A setup step's failure: retried as `jellyfinUnavailable` (reason `setupFailed` once attempts run out). */
  const setupFailure = (step: SetupStep, error: unknown): never => {
    if (error instanceof JobFailure) throw error;
    if (error instanceof CallError) throw new JobFailure('jellyfinUnavailable', error.detail, { reason: 'setupFailed', step });
    throw error;
  };

  /** `GET /System/Info/Public` every 2 s for up to 3 minutes: a first start of 12.x runs migrations. */
  async function reachable(signal: AbortSignal): Promise<{ Id: string; Version: string; StartupWizardCompleted: boolean }> {
    const deadline = now() + limits.jellyfinReachableMs;
    for (;;) {
      try {
        const response = await call('GET', '/System/Info/Public', { signal });
        return await readJson(response, 'GET /System/Info/Public');
      } catch (error) {
        if (!(error instanceof CallError) || now() >= deadline) setupFailure('reachable', error);
      }
      await sleep(limits.jellyfinPollMs, signal);
    }
  }

  async function wizard(payload: SetupPayload, signal: AbortSignal): Promise<void> {
    const { locale, admin } = payload;
    await call('POST', '/Startup/Configuration', {
      body: { UICulture: locale.uiCulture, MetadataCountryCode: locale.metadataCountry, PreferredMetadataLanguage: locale.metadataLanguage },
      signal,
    });
    // The wizard creates its user on the first read.
    await call('GET', '/Startup/User', { signal });
    await call('POST', '/Startup/User', { body: { Name: admin.username, Password: admin.password }, signal });
    await call('POST', '/Startup/RemoteAccess', { body: { EnableRemoteAccess: payload.remoteAccess, EnableAutomaticPortMapping: false }, signal });
    await call('POST', '/Startup/Complete', { signal });
  }

  /** Keeps the stored key if it works; otherwise signs in once, makes a key, keeps only the newest `omnarr` key, and logs out. */
  async function apiKey(payload: SetupPayload, signal: AbortSignal): Promise<{ apiKey: string; adminUserId: string; created: boolean }> {
    const stored = options.connection();
    if (stored?.apiKey && stored.adminUserId) {
      const works = await call('GET', '/System/Info', { authorization: tokenAuth(stored.apiKey), signal }).then(
        () => true,
        (error: unknown) => {
          if (error instanceof CallError && (error.status === 401 || error.status === 403)) return false;
          throw error;
        },
      );
      if (works) return { apiKey: stored.apiKey, adminUserId: stored.adminUserId, created: false };
    }
    let session: { AccessToken: string; User: { Id: string } };
    try {
      const response = await call('POST', '/Users/AuthenticateByName', {
        authorization: setupClient,
        body: { Username: payload.admin.username, Pw: payload.admin.password },
        signal,
      });
      session = await readJson(response, 'POST /Users/AuthenticateByName');
    } catch (error) {
      if (error instanceof CallError && error.status === 401)
        throw new JobFailure('jellyfinSetupNeeded', "Jellyfin refused the platform admin's password (POST /Users/AuthenticateByName).", {
          reason: 'credentialsNeeded',
          step: 'apiKey',
        });
      throw error;
    }
    const authorization = `${setupClient}, Token="${session.AccessToken}"`;
    await call('POST', '/Auth/Keys', { query: { app: 'omnarr' }, authorization, signal });
    const { Items } = await getJson<{ Items: { AccessToken: string; AppName: string; DateCreated: string }[] }>('/Auth/Keys', { authorization, signal });
    const ours = Items.filter((key) => key.AppName === 'omnarr').sort((a, b) => Date.parse(a.DateCreated) - Date.parse(b.DateCreated));
    const newest = ours.at(-1);
    if (!newest) throw new CallError(200, 'Jellyfin listed no omnarr key after making one (GET /Auth/Keys).');
    for (const older of ours.slice(0, -1)) await call('DELETE', `/Auth/Keys/${older.AccessToken}`, { authorization, signal });
    await call('POST', '/Sessions/Logout', { authorization, signal });
    return { apiKey: newest.AccessToken, adminUserId: session.User.Id, created: true };
  }

  type VirtualFolder = { ItemId: string; Locations: string[] };

  const libraryOptions = (payload: SetupPayload) => ({
    LibraryOptions: {
      // The platform tells Jellyfin about every change it makes.
      EnableRealtimeMonitor: false,
      PreferredMetadataLanguage: payload.locale.metadataLanguage,
      MetadataCountryCode: payload.locale.metadataCountry,
      EnableTrickplayImageExtraction: true,
      ExtractTrickplayImagesDuringLibraryScan: false,
      SaveTrickplayWithMedia: false,
      ...(payload.offline
        ? {
            MetadataSavers: [],
            TypeOptions: ['Series', 'Season', 'Episode', 'Movie'].map((Type) => ({ Type, MetadataFetchers: [], ImageFetchers: [] })),
          }
        : {}),
    },
  });

  /** A library is present when a folder's `Locations` holds its root; a present one is never renamed. A missing one is created. */
  async function libraries(payload: SetupPayload, key: string, signal: AbortSignal): Promise<SetupResult['libraries']> {
    const authorization = tokenAuth(key);
    const list = () => getJson<VirtualFolder[]>('/Library/VirtualFolders', { authorization, signal });
    let folders = await list();
    const result: SetupResult['libraries'] = [];
    for (const library of payload.libraries) {
      let folder = folders.find((f) => f.Locations.includes(library.rootPath));
      if (!folder) {
        await call('POST', '/Library/VirtualFolders', {
          query: { name: library.name, collectionType: library.kind === 'series' ? 'tvshows' : 'movies', paths: library.rootPath, refreshLibrary: 'false' },
          authorization,
          body: libraryOptions(payload),
          signal,
        });
        folders = await list();
        folder = folders.find((f) => f.Locations.includes(library.rootPath));
        if (!folder) throw new CallError(200, `Jellyfin listed no library on ${library.rootPath} after creating it (GET /Library/VirtualFolders).`);
      }
      result.push({ libraryId: library.libraryId, itemId: folder.ItemId });
    }
    return result;
  }

  type ServerConfiguration = { ServerName?: string | null };
  type LoginPageConfiguration = { LoginDisclaimer?: string | null; CustomCss?: string | null };

  async function branding(payload: SetupPayload, key: string, signal: AbortSignal): Promise<OmnarrBrandingClaim> {
    const authorization = tokenAuth(key);
    const [server, login] = await Promise.all([
      getJson<ServerConfiguration>('/System/Configuration', { authorization, signal }),
      getJson<LoginPageConfiguration>('/System/Configuration/branding', { authorization, signal }),
    ]);
    const current = { serverName: server.ServerName ?? '', loginDisclaimer: login.LoginDisclaimer ?? '', customCss: login.CustomCss ?? '' };
    const { next, claim } = planBranding(current, omnarrBranding(payload.webUrl), payload.brandingClaim ?? {});
    if (next.serverName !== current.serverName)
      await call('POST', '/System/Configuration', { authorization, body: { ...server, ServerName: next.serverName }, signal });
    if (next.loginDisclaimer !== current.loginDisclaimer || next.customCss !== current.customCss)
      await call('POST', '/System/Configuration/branding', {
        authorization,
        body: { ...login, LoginDisclaimer: next.loginDisclaimer, CustomCss: next.customCss },
        signal,
      });
    return claim;
  }

  const refreshItem = (itemId: string, authorization: string, signal: AbortSignal) =>
    call('POST', `/Items/${itemId}/Refresh`, {
      query: { Recursive: 'true', MetadataRefreshMode: 'Default', ImageRefreshMode: 'Default', ReplaceAllMetadata: 'false', ReplaceAllImages: 'false' },
      authorization,
      signal,
    });

  async function setup(payload: SetupPayload, onStep: (step: SetupStep, state: 'done') => void, signal: AbortSignal): Promise<SetupResult> {
    const steps: SetupStepState[] = [];
    const run = async <T>(step: SetupStep, work: () => Promise<T>): Promise<T> => {
      const value = await work().catch((error: unknown) => setupFailure(step, error));
      steps.push({ step, state: 'done', at: now() });
      onStep(step, 'done');
      return value;
    };
    const info = await run('reachable', () => reachable(signal));
    await run('wizard', async () => {
      if (!info.StartupWizardCompleted) await wizard(payload, signal);
    });
    const key = await run('apiKey', () => apiKey(payload, signal));
    const items = await run('libraries', () => libraries(payload, key.apiKey, signal));
    const brandingClaim = await run('branding', () => branding(payload, key.apiKey, signal));
    if (payload.mode === 'firstRun')
      await run('testRefresh', async () => {
        for (const { itemId } of items) await refreshItem(itemId, tokenAuth(key.apiKey), signal);
      });
    return {
      class: 'maintenance',
      action: 'setupJellyfin',
      serverId: info.Id,
      version: info.Version,
      adminUserId: key.adminUserId,
      ...(key.created ? { apiKey: key.apiKey } : {}),
      libraries: items,
      brandingClaim,
      steps,
    };
  }

  function readyKey(): { authorization: string; connection: JellyfinConnection } {
    const connection = options.connection();
    if (connection?.state !== 'ready' || !connection.apiKey) throw new JobFailure('jellyfinSetupNeeded', "Jellyfin isn't set up yet.");
    return { authorization: tokenAuth(connection.apiKey), connection };
  }

  const callFailure = (error: unknown): never => {
    if (!(error instanceof CallError)) throw error;
    if (error.status === 401 || error.status === 403) throw new JobFailure('jellyfinSetupNeeded', error.detail, { reason: 'keyRejected' });
    throw new JobFailure('jellyfinUnavailable', error.detail);
  };

  // ---- plays ----

  type Session = {
    UserId?: string;
    DeviceId: string;
    DeviceName: string;
    Client: string;
    NowPlayingItem?: { Id: string };
    PlayState?: { PlayMethod?: string };
    TranscodingInfo?: TranscodingInfo & { TranscodeReasons?: string[] };
  };

  /** One `GET /Sessions`: the admin's sessions that play an item, with how Jellyfin plays it (`playMethod`). */
  const observe: PlaybackTarget['observe'] = async (signal) => {
    const { authorization, connection } = readyKey();
    let sessions: Session[];
    try {
      sessions = await getJson<Session[]>('/Sessions', { query: { activeWithinSeconds: '600' }, authorization, signal });
    } catch (error) {
      return callFailure(error);
    }
    const plays: ActivePlay[] = [];
    for (const session of sessions) {
      const method = playMethod(session.PlayState?.PlayMethod, session.TranscodingInfo);
      if (session.UserId !== connection.adminUserId || !session.NowPlayingItem || !method) continue;
      plays.push({
        deviceId: session.DeviceId,
        deviceName: session.DeviceName,
        client: session.Client,
        itemRef: session.NowPlayingItem.Id,
        method,
        ...transcodeReasons(session.TranscodingInfo?.TranscodeReasons),
      });
    }
    return plays;
  };

  // ---- the password push ----

  /**
   * `POST /Users/Password?userId=<adminUserId>` with `{ NewPw }` and the key:
   * Jellyfin needs no current password with it. No ready connection, or a
   * refused key, ends the push: it can't land (`jellyfinPasswordNotPushed`).
   */
  async function pushPassword(_username: string, newPassword: string, signal: AbortSignal): Promise<void> {
    const connection = options.connection();
    if (connection?.state !== 'ready' || !connection.apiKey || !connection.adminUserId)
      throw new JobFailure('jellyfinPasswordNotPushed', "Jellyfin isn't set up, so the new password can't reach it.");
    try {
      await call('POST', '/Users/Password', {
        query: { userId: connection.adminUserId },
        authorization: tokenAuth(connection.apiKey),
        body: { NewPw: newPassword },
        signal,
      });
    } catch (error) {
      if (!(error instanceof CallError)) throw error;
      if (error.status === 401 || error.status === 403) throw new JobFailure('jellyfinPasswordNotPushed', error.detail);
      throw new JobFailure('jellyfinUnavailable', error.detail);
    }
  }

  return {
    setup,
    observe,
    pushPassword,
    readWatchState() {
      throw new Error('Reading Jellyfin watch state is a v2 step.');
    },
  };
}
