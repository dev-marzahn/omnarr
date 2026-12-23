// Site definitions in the web app: the picker's reasons
// and filter, a definition's settings as form fields, and the System page's
// definitions card. Kept here, not in .vue files, so `vp check` type-checks it.
import type {
  DefinitionMeta,
  DefinitionSetting,
  DefinitionSyncStatus,
  DefinitionType,
  SiteDefinitionRow,
  SiteSettings,
  StoredDefinitionSupport,
} from '@omnarr/contracts';

import type { FailureInfo, InfoRow } from './indexers';
import { hasText, type NoteNode, parseNote } from './siteNotes';

/** The regex translation's reasons (the support check's detail starts with one), as words. */
const REGEX: Record<string, string> = {
  atomicGroup: 'atomic group',
  conditional: 'conditional',
  balancingGroup: 'balancing group',
  inlineOption: 'a mid-pattern option',
  unicodeBlock: 'a Unicode block',
  anchor: 'an anchor',
  classEscape: 'a class escape',
  compile: "a pattern that doesn't compile",
};

/** The first word of a detail ("sparkle in search.fields.title" → "sparkle"). */
const head = (detail: string | undefined) => detail?.split(' ')[0] ?? '';

/** Why a definition can't be added, as the picker says it; undefined when it is supported. */
export function supportText(support: StoredDefinitionSupport): string | undefined {
  if (support.ok) return undefined;
  const { detail } = support;
  switch (support.reason) {
    case 'needsFlareSolverr':
      return 'Needs FlareSolverr';
    case 'captcha':
      return 'The login needs a captcha';
    case 'privateInP2':
      return 'Needs a login, which omnarr does not support yet';
    case 'loginMethod':
      return "Uses a login omnarr can't run";
    case 'unknownFilter':
      return `Uses a filter omnarr can't run: ${head(detail)}`;
    case 'unknownKey':
      return `Uses a setting omnarr doesn't know: ${head(detail)}`;
    case 'templateConstruct':
      return `Uses a template omnarr can't run: ${head(detail)}`;
    case 'regex':
      return `Uses a regex omnarr can't run: ${REGEX[head(detail)] ?? 'a pattern it cannot translate'}`;
    case 'dateLayout':
      return "Uses a date format omnarr can't read";
    case 'selector':
      return "Uses a selector omnarr can't parse";
    case 'unsupportedFeature':
      return `Uses something omnarr can't run: ${detail ?? 'unknown'}`;
    case 'tooLarge':
      return 'The file is too large';
    case 'invalidYaml':
      return "The file can't be read";
    case 'builtIn':
      return 'Built in: add Nyaa from the Site list';
    case 'replacedUpstream':
      return 'Prowlarr runs this site with its own code, which omnarr does not have';
  }
}

/** "Upstream update not applied: …". */
export const pendingText = (row: Pick<SiteDefinitionRow, 'pendingUpdate'>): string | undefined =>
  row.pendingUpdate
    ? `Upstream update not applied: ${supportText({ ok: false, reason: row.pendingUpdate.reason, ...(row.pendingUpdate.detail ? { detail: row.pendingUpdate.detail } : {}) })}`
    : undefined;

export const typeLabel = (type: DefinitionType): string => ({ public: 'Public', 'semi-private': 'Semi-private', private: 'Private' })[type];

export type TypeFilter = DefinitionType | 'all';

export type Catalogue = { addable: SiteDefinitionRow[]; blocked: SiteDefinitionRow[] };

export function filterCatalogue(rows: SiteDefinitionRow[], search: string, type: TypeFilter): Catalogue {
  const needle = search.trim().toLowerCase();
  const matching = rows
    .filter(
      (row) => (type === 'all' || row.type === type) && (!needle || row.name.toLowerCase().includes(needle) || row.definitionId.toLowerCase().includes(needle)),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  return { addable: matching.filter((row) => row.support.ok), blocked: matching.filter((row) => !row.support.ok) };
}

export const catalogueCount = ({ addable, blocked }: Catalogue): string =>
  `${addable.length} ${addable.length === 1 ? 'site' : 'sites'}${blocked.length ? `, ${blocked.length} more can't be added` : ''}`;

export const noMatchText = (type: TypeFilter): string => (type === 'all' ? 'No site matches.' : `No ${type} site matches.`);

type SelectLayout = { kind: 'select'; name: string; label: string; items: { value: string; label: string }[] };
type CheckboxLayout = { kind: 'checkbox'; name: string; label: string };
type LoginLayout = {
  kind: 'login';
  name: string;
  label: string;
  hidden: boolean;
  required: boolean;
  help: 'cookie' | 'userAgent' | undefined;
};
type Note = { kind: 'note'; name: string; nodes: NoteNode[] };
type FieldLayout = (SelectLayout & { preset: string }) | (CheckboxLayout & { preset: boolean }) | LoginLayout | Note;
type About = { label: string; nodes: NoteNode[] }[];

type Filled<Value> = { value: Value; changed: boolean };
export type LoginField = LoginLayout & Filled<string>;
type ValueField = (SelectLayout & Filled<string>) | (CheckboxLayout & Filled<boolean>) | LoginField;
export type SettingField = ValueField | Note;

export type SiteValues = { baseUrl: string; settings: SiteSettings };
export type SiteTyped = Partial<SiteValues>;
export type SiteLayout = { links: string[]; fields: FieldLayout[]; about: About };
export type SiteForm = { baseUrl: string; fields: SettingField[]; about: About };
type FormMeta = Pick<DefinitionMeta, 'type' | 'links' | 'settings'>;

const LOGIN_HELP: Partial<Record<string, LoginField['help']>> = { info_cookie: 'cookie', info_useragent: 'userAgent' };
const REQUIRED_LOGIN = new Set(['username', 'user', 'password', 'pass', 'cookie', 'useragent', 'apikey', 'passkey']);
const RENAMED_LABEL: Partial<Record<string, string>> = { APIKey: 'API key', PassKey: 'Passkey' };

const isLogin = ({ type }: DefinitionSetting): boolean => type === 'text' || type === 'password';
const isRequiredLogin = (meta: Pick<DefinitionMeta, 'type'>, setting: DefinitionSetting): boolean =>
  meta.type !== 'public' && isLogin(setting) && REQUIRED_LOGIN.has(setting.name);

function settingLabel({ name, label = name }: DefinitionSetting): string {
  return RENAMED_LABEL[label] ?? label;
}

const isChecked = (value: string | boolean | undefined): boolean => value === true || value === 'true';

export function siteLayout(meta: FormMeta): SiteLayout {
  const lastLogin = meta.settings.findLastIndex(isLogin);
  const layout: SiteLayout = { links: meta.links, fields: [], about: [] };
  for (const [index, setting] of meta.settings.entries()) {
    const { name, type } = setting;
    const label = settingLabel(setting);
    if (type === 'select') {
      const items = setting.options ?? [];
      const preset = (items.find(({ value }) => value === setting.default) ?? items[0])?.value ?? '';
      layout.fields.push({ kind: 'select', name, label, items, preset });
    } else if (type === 'checkbox') layout.fields.push({ kind: 'checkbox', name, label, preset: isChecked(setting.default) });
    else if (isLogin(setting)) {
      const help = LOGIN_HELP[meta.settings[index + 1]?.type ?? ''];
      layout.fields.push({ kind: 'login', name, label, hidden: type === 'password', required: isRequiredLogin(meta, setting), help });
    } else if (type.startsWith('info') && typeof setting.default === 'string') {
      const nodes = parseNote(setting.default);
      if (!hasText(nodes)) continue;
      const explainsLogin = lastLogin !== -1 && index <= lastLogin + 1;
      if (explainsLogin) layout.fields.push({ kind: 'note', name, nodes });
      else layout.about.push({ label, nodes });
    }
  }
  return layout;
}

function filledField(field: FieldLayout, typed: SiteSettings, stored: SiteSettings): SettingField {
  const typedValue = typed[field.name];
  const storedValue = stored[field.name];
  switch (field.kind) {
    case 'select': {
      const { preset, ...select } = field;
      const initial = String(storedValue ?? preset);
      const value = select.items.find((item) => item.value === typedValue)?.value ?? initial;
      return { ...select, value, changed: value !== initial };
    }
    case 'checkbox': {
      const { preset, ...checkbox } = field;
      const initial = isChecked(storedValue ?? preset);
      const value = typeof typedValue === 'boolean' ? typedValue : initial;
      return { ...checkbox, value, changed: value !== initial };
    }
    case 'login': {
      const value = typeof typedValue === 'string' ? typedValue : '';
      return { ...field, value, changed: value !== '' };
    }
    case 'note':
      return field;
  }
}

export function siteForm({ links, fields, about }: SiteLayout, typed: SiteTyped, stored?: SiteValues): SiteForm {
  const typedLink = links.find((link) => link === typed.baseUrl);
  return {
    baseUrl: typedLink ?? stored?.baseUrl ?? links[0] ?? '',
    fields: fields.map((field) => filledField(field, typed.settings ?? {}, stored?.settings ?? {})),
    about,
  };
}

export const hasRequiredLogin = ({ fields }: Pick<SiteForm, 'fields'>): boolean =>
  fields.every((field) => field.kind !== 'login' || !field.required || field.value !== '');

const valueFields = ({ fields }: SiteForm): ValueField[] => fields.filter((field) => field.kind !== 'note');
const settingsOf = (fields: ValueField[]): SiteSettings => Object.fromEntries(fields.map(({ name, value }) => [name, value]));

export const newSite = (form: SiteForm): SiteValues => ({
  baseUrl: form.baseUrl,
  settings: settingsOf(valueFields(form).filter(({ value }) => value !== '')),
});

export function siteEdit(form: SiteForm, stored: Pick<SiteValues, 'baseUrl'>): Partial<SiteValues> {
  const settings = settingsOf(valueFields(form).filter(({ changed }) => changed));
  return {
    ...(form.baseUrl === stored.baseUrl ? {} : { baseUrl: form.baseUrl }),
    ...(Object.keys(settings).length ? { settings } : {}),
  };
}

export type LoginRejection = { title: string; siteMessage: string | undefined; advice: string };
type RejectedLogin = Pick<FailureInfo, 'host' | 'siteMessage'>;

function rejectedLogin({ settings }: Pick<DefinitionMeta, 'settings'>): { what: string; advice: string } {
  const login = settings.filter(isLogin);
  const has = (...names: string[]) => login.some(({ name }) => names.includes(name));
  if (has('cookie'))
    return {
      what: 'cookie',
      advice: `It may have expired. Copy a new one${has('useragent') ? ', and the User-Agent of the same browser' : ''}.`,
    };
  if (has('username', 'user')) {
    const has2fa = login.some((setting) => /2fa/i.test(settingLabel(setting)));
    return { what: 'login', advice: has2fa ? 'Check the username, password and 2FA code.' : 'Check the username and password.' };
  }
  const apiKey = login.find(({ name }) => name === 'apikey');
  if (apiKey) {
    const what = settingLabel(apiKey) === 'API Token' ? 'API Token' : 'API key';
    return { what, advice: `Check the ${what}.` };
  }
  if (login.length > 0 && login.every(({ name }) => name === 'passkey')) return { what: 'passkey', advice: 'Check the passkey.' };
  return { what: 'login', advice: 'Check the settings above.' };
}

export function rejectedTest(meta: Pick<DefinitionMeta, 'settings'>, { host, siteMessage }: RejectedLogin): LoginRejection {
  const { what, advice } = rejectedLogin(meta);
  return { title: `${host} rejected the ${what}`, siteMessage, advice };
}

export function rejectedSave(meta: Pick<DefinitionMeta, 'settings'>, failure: RejectedLogin, editing: boolean): LoginRejection {
  const { title, siteMessage, advice } = rejectedTest(meta, failure);
  return { title: `Not saved: ${title}`, siteMessage, advice: editing ? `${advice} The stored login is unchanged.` : advice };
}

export function rejectedLastTry(
  meta: Pick<DefinitionMeta, 'settings'>,
  failure: RejectedLogin,
  lastTry: { time: string; triesAgain: boolean },
): LoginRejection {
  const { title, siteMessage, advice } = rejectedTest(meta, failure);
  return { title, siteMessage, advice: `${advice} Last try ${lastTry.time}${lastTry.triesAgain ? '; omnarr tries again at the next RSS check' : ''}.` };
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayAndClock = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const lastTryTime = (at: number, now: number): string => (new Date(at).toDateString() === new Date(now).toDateString() ? clock : dayAndClock).format(at);

/** The System page's definitions card. */
export function syncCardRows(status: DefinitionSyncStatus | null, formatTime: (ms: number) => string): InfoRow[] {
  if (!status) return [{ label: 'Last sync', value: 'Not synced yet' }];
  return [
    { label: 'Last sync', value: `${formatTime(status.at)} from ${status.source}` },
    { label: 'Supported', value: String(status.supported) },
    { label: 'Unsupported', value: String(status.unsupported) },
    { label: 'Update not applied', value: String(status.pending) },
    ...(status.failure ? [{ label: 'Last failure', value: status.failure.detail }] : []),
  ];
}
