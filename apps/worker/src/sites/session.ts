import type { IndexerFailure, SiteSettings } from '@omnarr/contracts';

import { type CookieJar, siteRequest, type SiteRequest, type SiteResponse } from './http.ts';
import { type IsForMembers, loggedOutFailure, logIn, type Site, SiteFailed } from './login.ts';

const KEPT_SESSIONS = 200;
const LOGIN_STANDS_FOR_TEST_MS = 5 * 60_000;

class SiteSession {
  private signedIn: { jar: CookieJar; at: number } | undefined;
  private rejection: IndexerFailure | undefined;
  private lastTurn: Promise<unknown> = Promise.resolve();

  public get jar(): CookieJar | undefined {
    return this.signedIn?.jar;
  }

  public signIn(site: Site): Promise<CookieJar> {
    return this.inTurn(async () => {
      if (this.signedIn) return this.signedIn.jar;
      if (this.rejection) throw new SiteFailed(this.rejection);
      return await this.logIn(site);
    });
  }

  public signInForTest(site: Site): Promise<CookieJar> {
    return this.inTurn(async () => {
      if (this.signedIn && this.signedIn.at >= site.now - LOGIN_STANDS_FOR_TEST_MS) return this.signedIn.jar;
      return await this.logIn(site);
    });
  }

  public loggedOut(jar: CookieJar): void {
    if (this.jar === jar) this.signedIn = undefined;
  }

  public reject(failure: IndexerFailure): SiteFailed {
    this.rejection = failure;
    return new SiteFailed(failure);
  }

  public allowLogin(): void {
    this.rejection = undefined;
  }

  private inTurn(work: () => Promise<CookieJar>): Promise<CookieJar> {
    const turn = this.lastTurn.then(work);
    this.lastTurn = turn.catch(() => undefined);
    return turn;
  }

  private async logIn(site: Site): Promise<CookieJar> {
    this.allowLogin();
    const jar = await logIn(site).catch((error: unknown) => {
      throw error instanceof SiteFailed && error.failure.kind === 'authRejected' ? this.reject(error.failure) : error;
    });
    this.signedIn = { jar, at: site.now };
    return jar;
  }
}

const sessions = new Map<string, { indexerId: string; session: SiteSession }>();

function sessionOf(indexerId: string, definitionId: string, siteLink: string, settings: SiteSettings): SiteSession {
  const details = JSON.stringify([definitionId, siteLink, Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : 1))]);
  const session = sessions.get(details)?.session ?? new SiteSession();
  for (const [key, held] of sessions) if (key === details || held.indexerId === indexerId) sessions.delete(key);
  sessions.set(details, { indexerId, session });
  for (const key of [...sessions.keys()].slice(0, -KEPT_SESSIONS)) sessions.delete(key);
  return session;
}

export class SiteClient {
  private readonly session: SiteSession;
  private mayLogIn = true;

  public constructor(
    private readonly site: Site,
    indexerId: string,
    settings: SiteSettings,
  ) {
    this.session = sessionOf(indexerId, site.definition.id, site.siteLink, settings);
  }

  public get siteHosts(): ReadonlySet<string> {
    return this.site.http.siteHosts;
  }

  public allowLogin(): void {
    this.session.allowLogin();
  }

  public async signInForTest(): Promise<void> {
    await this.signIn((site) => this.session.signInForTest(site));
  }

  public async send(request: SiteRequest, isForMembers: IsForMembers = () => false): Promise<SiteResponse> {
    let jar = this.session.jar ?? (await this.signIn());
    for (;;) {
      const response = await siteRequest(request, { ...this.site.http, jar });
      const failure = await loggedOutFailure({ request, response, jar, isForMembers }, this.site);
      if (!failure) return response;
      this.session.loggedOut(jar);
      if (!this.mayLogIn) throw this.session.reject(failure);
      jar = await this.signIn();
    }
  }

  private async signIn(enter = (site: Site) => this.session.signIn(site)): Promise<CookieJar> {
    const held = this.session.jar;
    const jar = await enter(this.site);
    if (jar !== held) this.mayLogIn = false;
    return jar;
  }
}
