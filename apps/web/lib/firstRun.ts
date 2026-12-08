import type { CreateAdminResult, DownloadClientsDetail, FirstRunStep, ScanStatus, SystemStatus } from '@omnarr/contracts';

/** Each step's frame. */
export const FRAME_PATH: Record<Exclude<FirstRunStep, 'done'>, string> = {
  account: '/setup',
  address: '/setup/address',
  indexer: '/setup/indexer',
  usenet: '/setup/usenet',
  torrents: '/setup/torrents',
  devices: '/setup/devices',
  metadata: '/setup/metadata',
  finish: '/setup/finish',
  existingMedia: '/setup/existing-media',
};
export const SETUP_ORDER = Object.keys(FRAME_PATH) as Exclude<FirstRunStep, 'done'>[];

export type ChecklistLine = { key: string; label: string; state: 'done' | 'pending' | 'failed' | 'skipped'; detail?: string };
export type Checklist = {
  lines: ChecklistLine[];
  mismatch?: string;
};

const clientState = (config: 'applied' | 'pending' | 'failed' | undefined): ChecklistLine['state'] =>
  config === 'applied' ? 'done' : config === 'failed' ? 'failed' : 'pending';

export function checklist(status: SystemStatus, clients: DownloadClientsDetail): Checklist {
  const { worker } = status;
  const mismatch =
    worker && !worker.accepted
      ? `Worker runs protocol v${worker.protocolVersion}; this release needs v${worker.expectedVersion}. Update the worker image to the same release tag.`
      : undefined;
  const nzbget = status.clients.find((row) => row.clientKind === 'nzbget');
  const qbittorrent = status.clients.find((row) => row.clientKind === 'qbittorrent');
  const lines: ChecklistLine[] = [
    worker?.connected
      ? { key: 'worker', label: `Worker connected · protocol v${worker.protocolVersion}`, state: 'done' }
      : mismatch
        ? { key: 'worker', label: `Worker v${worker!.protocolVersion} · needs v${worker!.expectedVersion}`, state: 'failed' }
        : { key: 'worker', label: 'Waiting for the worker', state: 'pending' },
    { key: 'nzbget', label: 'NZBGet configured', state: clientState(nzbget?.config) },
    clients.torrents.enabled
      ? { key: 'qbittorrent', label: 'qBittorrent configured', state: clientState(qbittorrent?.config ?? clients.torrents.config) }
      : { key: 'qbittorrent', label: 'qBittorrent skipped', state: 'skipped' },
  ];
  return {
    lines,
    ...(mismatch ? { mismatch } : {}),
  };
}

/**
 * The Usenet step's Continue: a provider is saved, wherever it was saved (Settings
 * too), so the step moves on without a second save.
 * A disabled row is only a Test login's (configStateText).
 */
export const usenetSaved = (usenet: DownloadClientsDetail['usenet']): boolean => usenet.enabled && usenet.server !== undefined;

export const usenetStepCanContinue = (usenet: DownloadClientsDetail['usenet'], backupsUnsaved: boolean): boolean => usenetSaved(usenet) && !backupsUnsaved;

export type UsenetStepEdits = { mainServerUnsaved: boolean; backupsUnsaved: boolean };

export const usenetStepLeadingButton = (usenet: DownloadClientsDetail['usenet'], edits: UsenetStepEdits): 'continue' | 'save' =>
  usenetStepCanContinue(usenet, edits.backupsUnsaved) && !edits.mainServerUnsaved ? 'continue' : 'save';

const ended = (scan: ScanStatus) => scan.run?.trigger === 'firstRun' && ['ready', 'failed', 'cancelled'].includes(scan.run.state);

/** The finish step starts `scan.start('firstRun')` once, when no first-run scan exists. */
export const shouldStartScan = (scan: ScanStatus): boolean => scan.run?.trigger !== 'firstRun';

export const canContinue = (status: SystemStatus, scan: ScanStatus): boolean => Boolean(status.worker?.connected) && ended(scan);

/** The finish step's `advance`: the existing-media step when the scan found untracked files, otherwise done. */
export const advanceTarget = (scan: ScanStatus): 'existingMedia' | 'done' =>
  scan.run && scan.run.counts.read - scan.run.counts.tracked > 0 ? 'existingMedia' : 'done';

const clock = (until: number) => new Date(until).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** The account step's text for each refusal of `setup.createAdmin`. */
export function refusalText(result: Extract<CreateAdminResult, { error: unknown }>, formatTime: (until: number) => string = clock): string {
  switch (result.error) {
    case 'wrongSetupPassword':
      return "That isn't the setup password. No account was created.";
    case 'locked':
      return `Too many wrong setup passwords. Try again at ${formatTime(result.until ?? Date.now())}.`;
    case 'invalidUsername':
      return 'Use 3–30 letters, digits, _ or .';
    case 'weakPassword':
      return 'Use at least 8 characters.';
    case 'adminExists':
      return 'An admin account already exists. Sign in instead.';
  }
}

export const COPY = {
  wrongCredentials: 'Wrong username or password.',
  rateLimited: 'Too many attempts. Try again in a few minutes.',
  accountHint: 'The admin account for omnarr.',
  setupPasswordHint: "You'll find it on the server: run `docker compose logs setup`, or use the `OMNARR_SETUP_PASSWORD` you set in `.env`.",
  usenetHint: "You won't need to open NZBGet.",
  done: 'Setup complete. Your library is empty.',
} as const;

export function addressLines(config: { webUrl: string; convexUrl: string; convexSiteUrl: string; ports: Record<'web' | 'convex' | 'convexSite', string> }) {
  const line = (label: string, url: string, port: string) => ({ label, value: url || `This browser's address on port ${port}` });
  return {
    lines: [
      line('Web app', config.webUrl, config.ports.web),
      line('Convex', config.convexUrl, config.ports.convex),
      line('Sign-in (auth)', config.convexSiteUrl, config.ports.convexSite),
    ],
    note: config.webUrl
      ? `Sign-in works only at ${config.webUrl}.`
      : `omnarr accepts sign-in from any address on port ${config.ports.web}. To use a domain, set OMNARR_WEB_URL, OMNARR_CONVEX_URL and OMNARR_CONVEX_SITE_URL in .env and run docker compose up -d.`,
  };
}
