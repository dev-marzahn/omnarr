// mergeOwnedOptions: NZBGet's `saveconfig` writes the whole file, so
// the platform's options replace NZBGet's in the list `loadconfig` read, and
// every other option stays as NZBGet has it.
import type { UsenetServer } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { mergeOwnedOptions, type NzbgetOption } from '../src/clients/nzbgetConfig.ts';
import { nzbgetFixture } from './fixtures/nzbget/load.ts';

const server: UsenetServer = { host: 'news.example', port: 563, ssl: true, username: 'reader', password: 'secret', connections: 8, level: 0 };
const valueOf = (options: NzbgetOption[], name: string) => options.find((option) => option.Name === name)?.Value;

/** What NZBGet 26.3's `loadconfig` returned for a file holding only the setup container's control keys. */
const minimal = () => nzbgetFixture<NzbgetOption>('loadconfig');

describe('mergeOwnedOptions', () => {
  test("from the setup container's minimal file: every owned option is set, and the control login is kept", () => {
    const { options, changed } = mergeOwnedOptions(minimal(), { server }, new Set());
    expect(changed).toBe(true);
    expect(Object.fromEntries(options.map((option) => [option.Name, option.Value]))).toEqual({
      ControlUsername: 'omnarr',
      ControlPassword: 'fixture-control-password',
      ControlIP: '0.0.0.0',
      ControlPort: '6789',
      RestrictedUsername: '',
      AddUsername: '',
      MainDir: '/data/downloads/usenet',
      DestDir: '${MainDir}/completed',
      InterDir: '${MainDir}/intermediate',
      NzbDir: '${MainDir}/nzb',
      QueueDir: '${MainDir}/queue',
      TempDir: '${MainDir}/tmp',
      LockFile: '/config/nzbget.lock',
      LogFile: '/config/nzbget.log',
      ConfigTemplate: '${AppDir}/webui/nzbget.conf.template',
      CertStore: '/app/nzbget/cacert.pem',
      // NZBGet's built-in default is no, which leaves certificate checks off.
      CertCheck: 'yes',
      'Category1.Name': 'platform-series',
      'Category1.DestDir': '',
      'Category2.Name': 'platform-movies',
      'Category2.DestDir': '',
      AppendCategoryDir: 'yes',
      'Server1.Active': 'yes',
      'Server1.Name': 'provider',
      'Server1.Level': '0',
      'Server1.Group': '0',
      'Server1.Host': 'news.example',
      'Server1.Port': '563',
      'Server1.Encryption': 'yes',
      'Server1.CertVerification': 'strict',
      'Server1.Username': 'reader',
      'Server1.Password': 'secret',
      'Server1.Connections': '8',
      'Server1.Retention': '0',
      HealthCheck: 'delete',
      ParCheck: 'auto',
      ParRepair: 'yes',
      ParRename: 'yes',
      RarRename: 'yes',
      DirectRename: 'yes',
      Unpack: 'yes',
      UnpackCleanupDisk: 'yes',
      Extensions: '',
      // An apply's reload keeps a file's finished articles.
      ContinuePartial: 'yes',
      DupeCheck: 'no',
      KeepHistory: '30',
      NzbCleanupDisk: 'yes',
      SecureControl: 'no',
      AuthorizedIP: '',
      FormAuth: 'no',
      UpdateCheck: 'none',
    });
  });

  test('options the platform does not own stay as NZBGet has them, in their place', () => {
    const current: NzbgetOption[] = [{ Name: 'ArticleCache', Value: '500' }, ...minimal(), { Name: 'WriteBuffer', Value: '1024' }];
    const { options } = mergeOwnedOptions(current, { server }, new Set());
    expect(options[0]).toEqual({ Name: 'ArticleCache', Value: '500' });
    expect(valueOf(options, 'WriteBuffer')).toBe('1024');
  });

  test('owned options a user changed inside NZBGet are overwritten', () => {
    const current = [...minimal(), { Name: 'HealthCheck', Value: 'park' }, { Name: 'Server1.Host', Value: 'evil.example' }];
    const { options, changed } = mergeOwnedOptions(current, { server }, new Set());
    expect(changed).toBe(true);
    expect(valueOf(options, 'HealthCheck')).toBe('delete');
    expect(valueOf(options, 'Server1.Host')).toBe('news.example');
  });

  test('every Server2.* and higher, and every Category3.* and higher, is removed', () => {
    const current = [
      ...minimal(),
      { Name: 'Server2.Host', Value: 'backup.example' },
      { Name: 'Server12.Active', Value: 'yes' },
      { Name: 'Category3.Name', Value: 'Movies' },
      { Name: 'Category4.DestDir', Value: '/x' },
      { Name: 'Server1.Optional', Value: 'no' },
    ];
    const { options } = mergeOwnedOptions(current, { server }, new Set());
    expect(options.map((option) => option.Name)).not.toEqual(expect.arrayContaining(['Server2.Host']));
    expect(options.filter((option) => /^(Server([2-9]|\d{2,})|Category([3-9]|\d{2,}))\./.test(option.Name))).toEqual([]);
    expect(valueOf(options, 'Server1.Optional')).toBe('no');
  });

  test('each backup server is Server2…n at Level 1, optional, with strict certificate checks; the main server stays Level 0', () => {
    const backupServers: UsenetServer[] = [
      { host: 'bonus.example', port: 443, ssl: true, username: 'reader2', password: 'secret2', connections: 4, level: 1 },
      { host: 'block.example', port: 119, ssl: false, username: '', password: '', connections: 2, level: 1 },
    ];
    const { options } = mergeOwnedOptions(minimal(), { server, backupServers }, new Set());
    const servers = Object.fromEntries(options.filter((option) => /^Server\d+\./.test(option.Name)).map((option) => [option.Name, option.Value]));
    expect(servers).toEqual({
      'Server1.Active': 'yes',
      'Server1.Name': 'provider',
      'Server1.Level': '0',
      'Server1.Group': '0',
      'Server1.Host': 'news.example',
      'Server1.Port': '563',
      'Server1.Encryption': 'yes',
      'Server1.CertVerification': 'strict',
      'Server1.Username': 'reader',
      'Server1.Password': 'secret',
      'Server1.Connections': '8',
      'Server1.Retention': '0',
      'Server2.Active': 'yes',
      'Server2.Name': 'backup-1',
      'Server2.Level': '1',
      'Server2.Optional': 'yes',
      'Server2.Group': '0',
      'Server2.Host': 'bonus.example',
      'Server2.Port': '443',
      'Server2.Encryption': 'yes',
      'Server2.CertVerification': 'strict',
      'Server2.Username': 'reader2',
      'Server2.Password': 'secret2',
      'Server2.Connections': '4',
      'Server2.Retention': '0',
      'Server3.Active': 'yes',
      'Server3.Name': 'backup-2',
      'Server3.Level': '1',
      'Server3.Optional': 'yes',
      'Server3.Group': '0',
      'Server3.Host': 'block.example',
      'Server3.Port': '119',
      'Server3.Encryption': 'no',
      'Server3.CertVerification': 'strict',
      'Server3.Username': '',
      'Server3.Password': '',
      'Server3.Connections': '2',
      'Server3.Retention': '0',
    });
    expect(valueOf(options, 'CertCheck')).toBe('yes');
  });

  test("each backup server's priority is its Level: 0 for the main server, then 1, 2 … as saved; equal levels share the work", () => {
    const at = (level: number, host: string): UsenetServer => ({ ...server, host, level, id: host });
    const { options } = mergeOwnedOptions(minimal(), { server, backupServers: [at(2, 'c.example'), at(1, 'a.example'), at(1, 'b.example')] }, new Set());
    const levels = ['Server1', 'Server2', 'Server3', 'Server4'].map((n) => [valueOf(options, `${n}.Host`), valueOf(options, `${n}.Level`)]);
    expect(levels).toEqual([
      ['news.example', '0'],
      ['c.example', '2'],
      ['a.example', '1'],
      ['b.example', '1'],
    ]);
  });

  test('a limit no server has reached writes nothing, and saved priorities with a gap stay as saved', () => {
    const backup = { ...server, host: 'bonus.example', level: 3 };
    const limit = { monthlyLimitGb: 50, resetDay: 1 };
    const { options } = mergeOwnedOptions(minimal(), { server: { ...server, limit }, backupServers: [{ ...backup, limit }] }, new Set());
    expect(options).toEqual(mergeOwnedOptions(minimal(), { server, backupServers: [backup] }, new Set()).options);
    expect(valueOf(options, 'Server2.Level')).toBe('3');
  });

  test.each([
    { out: 'the main server', paused: [1], running: ['no', 'yes 0 no', 'yes 0 no', 'yes 1 yes'] },
    { out: 'one of two servers sharing a level', paused: [2], running: ['yes 0', 'no', 'yes 1 yes', 'yes 2 yes'] },
    { out: 'a whole level between two others', paused: [2, 3], running: ['yes 0', 'no', 'no', 'yes 1 yes'] },
    { out: 'the main server and the first level', paused: [1, 2, 3], running: ['no', 'no', 'no', 'yes 0 no'] },
    { out: 'every server', paused: [1, 2, 3, 4], running: ['no', 'no', 'no', 'no'] },
  ])('with $out paused, the others run from level 0 up without a gap, and level 0 is not optional', ({ paused, running }) => {
    const at = (level: number, host: string): UsenetServer => ({ ...server, host, level, id: host });
    const desired = { server, backupServers: [at(1, 'a.example'), at(1, 'b.example'), at(2, 'c.example')] };
    const { options } = mergeOwnedOptions(minimal(), desired, new Set(paused));
    const shown = [1, 2, 3, 4].map((id) => {
      const [active, level, optional] = ['Active', 'Level', 'Optional'].map((option) => valueOf(options, `Server${id}.${option}`));
      return active === 'no' ? 'no' : [active, level, optional].filter(Boolean).join(' ');
    });
    expect(shown).toEqual(running);
    expect(mergeOwnedOptions(options, desired, new Set()).options).toEqual(mergeOwnedOptions(minimal(), desired, new Set()).options);
  });

  test("a backup server's options NZBGet added are kept; servers past the last backup are removed", () => {
    const backup: UsenetServer = { host: 'bonus.example', port: 563, ssl: true, username: 'r', password: 'p', connections: 4, level: 1 };
    const current = [
      ...minimal(),
      { Name: 'Server2.Cipher', Value: 'AES' },
      { Name: 'Server2.Host', Value: 'old.example' },
      { Name: 'Server3.Host', Value: 'removed.example' },
    ];
    const { options } = mergeOwnedOptions(current, { server, backupServers: [backup] }, new Set());
    expect(valueOf(options, 'Server2.Cipher')).toBe('AES');
    expect(valueOf(options, 'Server2.Host')).toBe('bonus.example');
    expect(valueOf(options, 'Server3.Host')).toBeUndefined();
  });

  test('a config that already holds every backup server is unchanged; a removed backup is a change', () => {
    const backup: UsenetServer = { host: 'bonus.example', port: 563, ssl: true, username: 'r', password: 'p', connections: 4, level: 1 };
    const once = mergeOwnedOptions(minimal(), { server, backupServers: [backup] }, new Set()).options;
    expect(mergeOwnedOptions(once, { server, backupServers: [backup] }, new Set()).changed).toBe(false);
    const removed = mergeOwnedOptions(once, { server }, new Set());
    expect(removed.changed).toBe(true);
    expect(removed.options.filter((option) => option.Name.startsWith('Server2.'))).toEqual([]);
  });

  test('the SSL setting maps onto Server1.Encryption', () => {
    expect(valueOf(mergeOwnedOptions(minimal(), { server: { ...server, ssl: false, port: 119 } }, new Set()).options, 'Server1.Encryption')).toBe('no');
  });
});
