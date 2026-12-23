// Wording and helpers for site definitions: the picker's
// reasons, its search and type filter, the settings form's fields, and the
// System page's definitions card.
import type { DefinitionMeta, DefinitionSetting, DefinitionSyncStatus, SiteDefinitionRow, StoredDefinitionSupport } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import {
  catalogueCount,
  filterCatalogue,
  hasRequiredLogin,
  lastTryTime,
  newSite,
  rejectedLastTry,
  rejectedSave,
  rejectedTest,
  siteEdit,
  siteForm,
  siteLayout,
  type SiteTyped,
  type SiteValues,
  supportText,
  syncCardRows,
  typeLabel,
} from '../lib/sites';

const row = (definitionId: string, name: string, extra: Partial<SiteDefinitionRow> = {}): SiteDefinitionRow => ({
  definitionId,
  source: 'upstream',
  name,
  type: 'public',
  language: 'en-US',
  support: { ok: true },
  ...extra,
});

describe('supportText: every reason the picker shows', () => {
  test.each([
    [{ ok: true }, undefined],
    [{ ok: false, reason: 'needsFlareSolverr' }, 'Needs FlareSolverr'],
    [{ ok: false, reason: 'captcha' }, 'The login needs a captcha'],
    [{ ok: false, reason: 'privateInP2' }, 'Needs a login, which omnarr does not support yet'],
    [{ ok: false, reason: 'loginMethod' }, "Uses a login omnarr can't run"],
    [{ ok: false, reason: 'unknownFilter', detail: 'sparkle in search.fields.title' }, "Uses a filter omnarr can't run: sparkle"],
    [{ ok: false, reason: 'unknownKey', detail: 'search.shiny' }, "Uses a setting omnarr doesn't know: search.shiny"],
    [{ ok: false, reason: 'templateConstruct', detail: 'printf in search.inputs' }, "Uses a template omnarr can't run: printf"],
    [{ ok: false, reason: 'regex', detail: 'atomicGroup ((?> at 3) in search.fields.title' }, "Uses a regex omnarr can't run: atomic group"],
    [{ ok: false, reason: 'regex', detail: 'inlineOption ((?i) at 9) in search.keywordsfilters' }, "Uses a regex omnarr can't run: a mid-pattern option"],
    [{ ok: false, reason: 'dateLayout', detail: 'the specifier "gg" in "yyyy gg" in search.fields.date' }, "Uses a date format omnarr can't read"],
    [{ ok: false, reason: 'selector' }, "Uses a selector omnarr can't parse"],
    [{ ok: false, reason: 'unsupportedFeature', detail: 'certificates' }, "Uses something omnarr can't run: certificates"],
    [{ ok: false, reason: 'tooLarge' }, 'The file is too large'],
    [{ ok: false, reason: 'invalidYaml' }, "The file can't be read"],
    [{ ok: false, reason: 'builtIn' }, 'Built in: add Nyaa from the Site list'],
    [{ ok: false, reason: 'replacedUpstream' }, 'Prowlarr runs this site with its own code, which omnarr does not have'],
  ] as const)('%o', (support, text) => {
    expect(supportText(support satisfies StoredDefinitionSupport)).toBe(text);
  });
});

describe('filterCatalogue', () => {
  const rows = [row('tokyotosho', 'Tokyo Toshokan'), row('privy', 'Privy', { type: 'private' }), row('acgrip', 'ACG.RIP', { language: 'zh-CN' })];

  test('matches the name or id, ignoring case, and the type', () => {
    expect(filterCatalogue(rows, 'TOKYO', 'all').addable.map((r) => r.definitionId)).toEqual(['tokyotosho']);
    expect(filterCatalogue(rows, 'acg', 'all').addable.map((r) => r.definitionId)).toEqual(['acgrip']);
    expect(filterCatalogue(rows, '', 'private').addable.map((r) => r.definitionId)).toEqual(['privy']);
  });

  test('definitions that can be added are apart from the blocked ones, each by name and counted', () => {
    const mixed = [row('b', 'Beta', { support: { ok: false, reason: 'captcha' } }), row('c', 'Charlie'), row('a', 'Alpha')];
    const catalogue = filterCatalogue(mixed, '', 'all');
    expect(catalogue.addable.map((r) => r.definitionId)).toEqual(['a', 'c']);
    expect(catalogue.blocked.map((r) => r.definitionId)).toEqual(['b']);
    expect(catalogueCount(catalogue)).toBe("2 sites, 1 more can't be added");
    expect(catalogueCount(filterCatalogue(mixed, 'alpha', 'all'))).toBe('1 site');
  });

  test('types read as words', () => {
    expect([typeLabel('public'), typeLabel('semi-private'), typeLabel('private')]).toEqual(['Public', 'Semi-private', 'Private']);
  });
});

const META: DefinitionMeta = {
  name: 'Lantern Site',
  type: 'public',
  links: ['https://lantern.test/', 'https://mirror.lantern.test/'],
  settings: [
    {
      name: 'sort',
      type: 'select',
      label: 'Sort',
      default: 'added',
      options: [
        { value: 'added', label: 'Date added' },
        { value: 'seeders', label: 'Seeders' },
      ],
    },
    { name: 'freeleech', type: 'checkbox', label: 'Free only', default: false },
    { name: 'passkey', type: 'password', label: 'Passkey' },
    { name: 'note', type: 'info', label: 'About', default: 'Paced.' },
    { name: 'info_category_8000', type: 'info_category_8000', label: 'Other', default: 'Unmapped categories go to Other.' },
  ],
  modes: { search: ['q'] },
  categories: [5070],
};

const formOf = (meta: DefinitionMeta, typed: SiteTyped, stored?: SiteValues) => siteForm(siteLayout(meta), typed, stored);

describe('the settings form', () => {
  test('controls in the order of the file; the note after the last login field stays with it, a later one goes to About', () => {
    expect(formOf(META, {})).toEqual({
      baseUrl: 'https://lantern.test/',
      fields: [
        {
          kind: 'select',
          name: 'sort',
          label: 'Sort',
          value: 'added',
          changed: false,
          items: [
            { value: 'added', label: 'Date added' },
            { value: 'seeders', label: 'Seeders' },
          ],
        },
        { kind: 'checkbox', name: 'freeleech', label: 'Free only', value: false, changed: false },
        { kind: 'login', name: 'passkey', label: 'Passkey', value: '', changed: false, hidden: true, required: false },
        { kind: 'note', name: 'note', nodes: ['Paced.'] },
      ],
      about: [{ label: 'Other', nodes: ['Unmapped categories go to Other.'] }],
    });
  });

  test('a site without login fields puts every note in About, and a note without text shows nowhere', () => {
    const settings: DefinitionSetting[] = [
      { name: 'first', type: 'info', label: 'First', default: 'Read me.' },
      { name: 'picture', type: 'info', label: 'Picture', default: '<img src="https://lantern.test/x.png">' },
    ];
    const { fields, about } = formOf({ ...META, settings }, {});
    expect({ fields, about }).toEqual({ fields: [], about: [{ label: 'First', nodes: ['Read me.'] }] });
  });

  test('a private site requires its known login fields, and omnarr helps with the cookie and the User-Agent', () => {
    const settings: DefinitionSetting[] = [
      { name: 'cookie', type: 'text', label: 'Cookie' },
      { name: 'info_cookie', type: 'info_cookie' },
      { name: 'useragent', type: 'text', label: 'User-Agent' },
      { name: 'info_useragent', type: 'info_useragent' },
      { name: 'apikey', type: 'text', label: 'APIKey' },
      { name: '2facode', type: 'text', label: '2FA code' },
    ];
    const site: DefinitionMeta = { ...META, type: 'private', settings };
    const filled = { cookie: 'uid=1', useragent: 'Browser', apikey: 'demo' };
    expect(formOf(site, { settings: filled }).fields).toEqual([
      { kind: 'login', name: 'cookie', label: 'Cookie', value: 'uid=1', changed: true, hidden: false, required: true, help: 'cookie' },
      { kind: 'login', name: 'useragent', label: 'User-Agent', value: 'Browser', changed: true, hidden: false, required: true, help: 'userAgent' },
      { kind: 'login', name: 'apikey', label: 'API key', value: 'demo', changed: true, hidden: false, required: true },
      { kind: 'login', name: '2facode', label: '2FA code', value: '', changed: false, hidden: false, required: false },
    ]);
    expect(hasRequiredLogin(formOf(site, { settings: filled }))).toBe(true);
    expect(hasRequiredLogin(formOf(site, { settings: { ...filled, useragent: '' } }))).toBe(false);
    expect(hasRequiredLogin(formOf({ ...site, type: 'public' }, {}))).toBe(true);
  });

  test('a new site sends its defaults and what was typed, but no empty login field', () => {
    expect(newSite(formOf(META, { settings: { passkey: '' } }))).toEqual({
      baseUrl: 'https://lantern.test/',
      settings: { sort: 'added', freeleech: false },
    });
    expect(newSite(formOf(META, { settings: { sort: 'seeders', passkey: 'key' } })).settings).toEqual({ sort: 'seeders', freeleech: false, passkey: 'key' });
  });

  test('an edit sends only what changed, so an untouched or emptied login field keeps the stored one', () => {
    const stored = { baseUrl: 'https://lantern.test/', settings: { sort: 'seeders', freeleech: true } };
    const edit = (typed: SiteTyped) => siteEdit(formOf(META, typed, stored), stored);
    expect(edit({})).toEqual({});
    expect(edit({ settings: { passkey: '' } })).toEqual({});
    expect(edit({ settings: { sort: 'seeders' } })).toEqual({});
    expect(edit({ settings: { passkey: 'new' } })).toEqual({ settings: { passkey: 'new' } });
    expect(edit({ settings: { freeleech: false } })).toEqual({ settings: { freeleech: false } });
    expect(edit({ baseUrl: 'https://mirror.lantern.test/' })).toEqual({ baseUrl: 'https://mirror.lantern.test/' });
  });

  describe('a definition that syncs while the form is open', () => {
    const typed: SiteTyped = { baseUrl: 'https://mirror.lantern.test/', settings: { username: 'leaf', pin: '12', sort: 'seeders' } };
    const synced: DefinitionMeta = {
      ...META,
      links: ['https://lantern.test/'],
      settings: [
        { name: 'username', type: 'text', label: 'Username' },
        { name: 'sort', type: 'select', label: 'Sort', default: 'size', options: [{ value: 'size', label: 'Size' }] },
      ],
    };

    test('a new site keeps what was typed and drops the settings, options and link the site no longer has', () => {
      expect(newSite(formOf(synced, typed))).toEqual({ baseUrl: 'https://lantern.test/', settings: { username: 'leaf', sort: 'size' } });
    });

    test('an edit sends neither what is gone nor a changed default', () => {
      const stored = { baseUrl: 'https://lantern.test/', settings: {} };
      expect(siteEdit(formOf(synced, {}, stored), stored)).toEqual({});
      expect(siteEdit(formOf(synced, typed, stored), stored)).toEqual({ settings: { username: 'leaf' } });
    });
  });
});

describe('a rejected login', () => {
  const login = (...settings: [name: string, label: string][]) => ({ settings: settings.map(([name, label]) => ({ name, type: 'text', label })) });
  const failure = { host: 'lantern.test' };

  test.each([
    [login(['cookie', 'Cookie'], ['useragent', 'User-Agent']), 'cookie', 'It may have expired. Copy a new one, and the User-Agent of the same browser.'],
    [login(['cookie', 'Cookie']), 'cookie', 'It may have expired. Copy a new one.'],
    [login(['username', 'Username'], ['password', 'Password'], ['2facode', '2FA code']), 'login', 'Check the username, password and 2FA code.'],
    [login(['user', 'Username'], ['pass', 'Password']), 'login', 'Check the username and password.'],
    [login(['apikey', 'APIKey'], ['passkey', 'Passkey']), 'API key', 'Check the API key.'],
    [login(['apikey', 'API Token']), 'API Token', 'Check the API Token.'],
    [login(['passkey', 'PassKey']), 'passkey', 'Check the passkey.'],
    [login(['staffpass', 'Staff Pass']), 'login', 'Check the settings above.'],
    [login(), 'login', 'Check the settings above.'],
  ])('%j names what to check', (meta, what, advice) => {
    expect(rejectedTest(meta, failure)).toEqual({ title: `lantern.test rejected the ${what}`, advice });
  });

  const meta = login(['username', 'Username'], ['password', 'Password']);

  test('Save says nothing was saved, and on an edit that the stored login stays', () => {
    const says = { ...failure, siteMessage: 'Invalid <b>password</b>.' };
    expect(rejectedSave(meta, says, false)).toEqual({
      title: 'Not saved: lantern.test rejected the login',
      siteMessage: 'Invalid <b>password</b>.',
      advice: 'Check the username and password.',
    });
    expect(rejectedSave(meta, says, true).advice).toBe('Check the username and password. The stored login is unchanged.');
  });

  test('the last try promises another one only while the indexer is enabled', () => {
    expect(rejectedLastTry(meta, failure, { time: '14:05', triesAgain: true }).advice).toBe(
      'Check the username and password. Last try 14:05; omnarr tries again at the next RSS check.',
    );
    expect(rejectedLastTry(meta, failure, { time: '14:05', triesAgain: false }).advice).toBe('Check the username and password. Last try 14:05.');
  });

  test('a try from another day shows its date, even less than 24 hours ago', () => {
    const now = new Date(2026, 11, 13, 9, 0).getTime();
    expect(lastTryTime(new Date(2026, 11, 13, 8, 5).getTime(), now)).not.toContain('13');
    expect(lastTryTime(new Date(2026, 11, 12, 14, 5).getTime(), now)).toContain('12');
  });
});

describe('the System page card', () => {
  test('the last sync, its source, the counts and the failure', () => {
    const time = (ms: number) => new Date(ms).toISOString().slice(11, 16);
    const ok: DefinitionSyncStatus = {
      at: Date.UTC(2026, 10, 20, 2, 30),
      ok: true,
      source: 'indexers.prowlarr.com',
      supported: 52,
      unsupported: 533,
      pending: 1,
    };
    expect(syncCardRows(ok, time)).toEqual([
      { label: 'Last sync', value: '02:30 from indexers.prowlarr.com' },
      { label: 'Supported', value: '52' },
      { label: 'Unsupported', value: '533' },
      { label: 'Update not applied', value: '1' },
    ]);
    expect(
      syncCardRows({ ...ok, ok: false, failure: { code: 'definitionSyncFailed', detail: 'indexers.prowlarr.com answered HTTP 503.' } }, time),
    ).toContainEqual({
      label: 'Last failure',
      value: 'indexers.prowlarr.com answered HTTP 503.',
    });
    expect(syncCardRows(null, time)).toEqual([{ label: 'Last sync', value: 'Not synced yet' }]);
  });
});
