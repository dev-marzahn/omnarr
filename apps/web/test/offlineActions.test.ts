import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { effectScope, ref, shallowRef, watch } from 'vue';

import { type OfflineDownload, offlineDownloads, type OfflineDownloads, type OfflineStatus } from '../lib/offline/downloads';
import type { OfflineRecord } from '../lib/offline/record';
import type { OfflineSupport } from '../lib/offline/support';
import { offlineActions, type OfflineScreen } from '../lib/offlineActions';
import type { StartFailure } from '../lib/offlineDialogs';
import { viewOf } from '../lib/offlineLooks';
import { steadyDownloads } from '../lib/offlineProgress';
import { deviceOf, downloadOf, MIB, Phone, Server, title, unitId, videoBytes } from './offlineFakes';

const PILOT = unitId('pilot');
const SECOND = unitId('second');
const VIDEO = videoBytes(19 * MIB, 7);
const NOBODY_ELSE = { ownBytes: 0, othersBytes: 0 };

let phone: Phone;
let server: Server;
let opened: OfflineDownloads[];
let browserStorage: Map<string, string>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  phone = new Phone();
  server = new Server();
  server.videos = [{ fileId: 'first', bytes: VIDEO }];
  opened = [];
  browserStorage = new Map();
  vi.stubGlobal('fetch', server.fetch);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => browserStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void browserStorage.set(key, value),
  });
});

afterEach(() => {
  for (const offline of opened) offline.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Setting = { viewerId?: string; support?: OfflineSupport; checksSupport?: boolean; iphoneTab?: boolean; answers?: boolean[] };

function openOmnarr({ viewerId = 'ana', support = 'supported', checksSupport = false, iphoneTab = false, answers = [] }: Setting = {}) {
  const knownSupport = ref(checksSupport ? undefined : support);
  const { device } = deviceOf(phone, server, knownSupport);
  const offline = offlineDownloads(viewerId, device);
  opened.push(offline);
  const asked: { title: string; text: string; buttons: string[] }[] = [];
  const failures: StartFailure[] = [];
  const shown = { hints: 0, hintIsOpen: false };
  const isPlayerOpen = ref(false);
  const isListOpen = ref(false);
  const screen: OfflineScreen = {
    isPlayerOpen: () => isPlayerOpen.value,
    viewerId: () => viewerId,
    ask: (dialog) => {
      asked.push({ title: dialog.title, text: dialog.text, buttons: dialog.buttons.map(({ label }) => label) });
      return Promise.resolve(answers.shift() ?? false);
    },
    sayKeepOpen: () => {
      shown.hints += 1;
      shown.hintIsOpen = true;
      return () => (shown.hintIsOpen = false);
    },
    sayNotStarted: (failure) => void failures.push(failure),
    isIphoneTab: () => iphoneTab,
    showsList: () => isListOpen.value,
    openList: () => Promise.resolve((isListOpen.value = true)),
  };
  const actions = offlineActions({ ...offline, support: device.support }, screen);
  const statusOf = (unit = PILOT) => offline.downloads.value.find((download) => download.title.unitId === unit)?.status;
  return { offline, actions, asked, failures, shown, isPlayerOpen, isListOpen, statusOf, learnsSupport: () => (knownSupport.value = support) };
}

async function until(assertion: () => void): Promise<void> {
  for (let tick = 0; tick < 1000; tick++) {
    try {
      return assertion();
    } catch {
      await vi.advanceTimersByTimeAsync(100);
      await new Promise((turned) => setImmediate(turned));
    }
  }
  assertion();
}

async function finished(work: Promise<void>): Promise<void> {
  let isDone = false;
  const watched = work.finally(() => (isDone = true));
  await until(() => expect(isDone).toBe(true));
  return watched;
}

describe('a tap on Download', () => {
  test.each([
    ['plain http, also in an iPhone tab', { support: 'needsHttps', iphoneTab: true }, "Downloading needs omnarr's secure address"],
    ['an old browser, also in an iPhone tab', { support: 'noStorage', iphoneTab: true }, "This browser can't store videos"],
    ['an iPhone tab', { iphoneTab: true }, 'Download from your Home Screen instead'],
  ] satisfies [string, Setting, string][])('on %s says only that, and starts nothing', async (_where, setting, message) => {
    const { actions, asked, shown } = openOmnarr(setting);
    await finished(actions.download(title('pilot')));
    expect(asked.map((dialog) => dialog.title)).toEqual([message]);
    expect([phone.records.size, server.linksAsked, shown.hints]).toEqual([0, 0, 0]);
  });

  test('"Download here anyway" starts it, and this tab asks that Viewer no more, but the next one', async () => {
    const ana = openOmnarr({ iphoneTab: true, answers: [true] });
    await finished(ana.actions.download(title('pilot')));
    expect(phone.records.size).toBe(1);

    const later = openOmnarr({ iphoneTab: true });
    await finished(later.actions.download(title('second')));
    expect(later.asked).toEqual([]);

    const ben = openOmnarr({ viewerId: 'ben', iphoneTab: true });
    await finished(ben.actions.download(title('pilot')));
    expect(ben.asked).toHaveLength(1);
  });

  test('hints to keep omnarr open once per Viewer', async () => {
    const ana = openOmnarr();
    await finished(ana.actions.download(title('pilot')));
    await finished(ana.actions.download(title('second')));
    expect(ana.shown.hints).toBe(1);

    const later = openOmnarr();
    await finished(later.actions.download(title('third')));
    expect(later.shown.hints).toBe(0);

    const ben = openOmnarr({ viewerId: 'ben' });
    await finished(ben.actions.download(title('pilot')));
    expect(ben.shown.hints).toBe(1);
  });

  test('keeps the hint for the next download when this one is cancelled before its first byte', async () => {
    server.streamAnswers = false;
    const { actions, asked, shown, statusOf } = openOmnarr();
    const tap = actions.download(title('pilot'));
    await until(() => expect(statusOf()).toEqual({ name: 'downloading' }));
    await finished(actions.leave(PILOT));
    await finished(tap);
    expect([asked, shown.hints]).toEqual([[], 0]);

    server.streamAnswers = true;
    await finished(actions.download(title('second')));
    expect(shown.hints).toBe(1);
  });

  test.each([
    ['is finished', () => (server.stallsAfterBytes = Infinity), { name: 'finished' }],
    ['is cancelled', (offline) => offline.remove(SECOND), undefined],
    ['is stopped by an error', () => (server.linksRefused = { error: 'notPlayable' }), { name: 'stopped', reason: 'gone' }],
  ] satisfies [string, (offline: OfflineDownloads) => unknown, OfflineStatus | undefined][])(
    'the hint outlasts the first of two downloads and goes once the last %s',
    async (_how, endLast, endsAs) => {
      server.stallsAfterBytes = 10 * MIB;
      const { offline, actions, shown, statusOf } = openOmnarr();
      await finished(actions.download(title('pilot')));
      await finished(actions.download(title('second')));
      await offline.remove(PILOT);
      await until(() => expect(offline.downloads.value.map(({ storedBytes }) => storedBytes > 0)).toEqual([true]));
      expect(shown.hintIsOpen).toBe(true);

      await endLast(offline);
      await until(() => expect(shown.hintIsOpen).toBe(false));
      expect(statusOf(SECOND)).toEqual(endsAs);
    },
  );

  test('the hint goes when the Player opens and does not come back', async () => {
    server.stallsAfterBytes = 10 * MIB;
    const { actions, shown, isPlayerOpen } = openOmnarr();
    await finished(actions.download(title('pilot')));
    expect(shown.hintIsOpen).toBe(true);
    isPlayerOpen.value = true;
    await until(() => expect(shown.hintIsOpen).toBe(false));
    isPlayerOpen.value = false;
    await finished(actions.download(title('second')));
    expect(shown).toEqual({ hints: 1, hintIsOpen: false });
  });

  test('keeps the hint for the next download when this one starts with the Player open', async () => {
    server.stallsAfterBytes = 10 * MIB;
    const { actions, shown, isPlayerOpen } = openOmnarr();
    isPlayerOpen.value = true;
    await finished(actions.download(title('pilot')));
    expect(shown.hints).toBe(0);
    isPlayerOpen.value = false;
    await finished(actions.download(title('second')));
    expect(shown).toEqual({ hints: 1, hintIsOpen: true });
  });

  test('takes no second tap while the phone still checks its storage', async () => {
    const { actions, asked, learnsSupport } = openOmnarr({ support: 'noStorage', checksSupport: true });
    const taps = [actions.download(title('pilot')), actions.download(title('pilot'))];
    expect(actions.isStarting(PILOT)).toBe(true);
    learnsSupport();
    await finished(Promise.all(taps).then(() => undefined));
    expect(asked).toHaveLength(1);
    expect(actions.isStarting(PILOT)).toBe(false);
  });

  test('stops saying "Starting" when the server keeps failing, so the download can be cancelled', async () => {
    server.videoStatus = 500;
    const { actions, shown, statusOf } = openOmnarr();
    await finished(actions.download(title('pilot')));
    expect(actions.isStarting(PILOT)).toBe(false);
    expect(statusOf()).toEqual({ name: 'downloading' });
    expect(shown.hints).toBe(0);
  });

  test('says why it cannot start when the title just left the server', async () => {
    server.linksRefused = { error: 'notPlayable' };
    const { actions, failures } = openOmnarr();
    await finished(actions.download(title('pilot')));
    expect(failures).toEqual(['gone']);
  });
});

describe('a phone without the space', () => {
  test('refuses at the tap with what is needed and used, and leaves the title as it was', async () => {
    const { offline, actions, asked, isListOpen, statusOf } = openOmnarr({ answers: [true] });
    await finished(actions.download(title('pilot')));
    await until(() => expect(statusOf()).toEqual({ name: 'finished' }));

    phone.quotaBytes = 5 * MIB;
    await finished(actions.download(title('second')));
    expect(asked).toEqual([
      {
        title: 'Not enough space on this phone',
        text: 'This download needs 20 MB. Yours already use 20 MB.',
        buttons: ["See what's on this phone", 'Close'],
      },
    ]);
    expect(isListOpen.value).toBe(true);
    await until(() => expect(offline.downloads.value.map((download) => download.title.unitId)).toEqual([PILOT]));
  });

  test('offers no way to the list when the list is already open', async () => {
    const { actions, asked, isListOpen, statusOf } = openOmnarr();
    await finished(actions.download(title('pilot')));
    await until(() => expect(statusOf()).toEqual({ name: 'finished' }));

    isListOpen.value = true;
    phone.quotaBytes = 5 * MIB;
    await finished(actions.download(title('second')));
    expect(asked.map(({ buttons }) => buttons)).toEqual([['Close']]);
  });

  test('keeps a copy the phone deleted in the list when it cannot be downloaded again, and downloads it once there is space', async () => {
    await finished(openOmnarr().actions.download(title('pilot')));
    await until(() => expect([...phone.records.values()].map(({ finishedAt }) => typeof finishedAt)).toEqual(['number']));
    for (const offline of opened) offline.stop();
    phone.videos.clear();

    phone.quotaBytes = 5 * MIB;
    const { offline, actions, asked, statusOf } = openOmnarr();
    await until(() => expect(statusOf()).toEqual({ name: 'cleared' }));
    const listed: number[] = [];
    const stopWatching = watch(offline.downloads, (downloads) => listed.push(downloads.length), { flush: 'sync' });
    await finished(actions.download(title('pilot')));
    expect(asked.map((dialog) => dialog.text)).toEqual(['This download needs 20 MB.']);
    expect(statusOf()).toEqual({ name: 'cleared' });

    phone.quotaBytes = Infinity;
    await finished(actions.download(title('pilot')));
    await until(() => expect(statusOf()).toEqual({ name: 'finished' }));
    stopWatching();
    expect(new Set(listed)).toEqual(new Set([1]));
  });

  test('never brings back a deleted copy that an earlier download already replaced', async () => {
    await finished(openOmnarr().actions.download(title('pilot')));
    await until(() => expect([...phone.records.values()].map(({ finishedAt }) => typeof finishedAt)).toEqual(['number']));
    for (const offline of opened) offline.stop();
    phone.videos.clear();
    const { offline, actions, statusOf } = openOmnarr();
    await until(() => expect(statusOf()).toEqual({ name: 'cleared' }));
    await finished(actions.download(title('pilot')));
    await until(() => expect(statusOf()).toEqual({ name: 'finished' }));
    await offline.remove(PILOT);

    phone.quotaBytes = 5 * MIB;
    const otherTab = openOmnarr();
    await otherTab.offline.start(title('pilot'));
    await until(() => expect(otherTab.statusOf()).toEqual({ name: 'stopped', reason: 'noSpaceToStart' }));
    otherTab.offline.stop();

    await finished(actions.download(title('pilot')));
    expect(phone.records.size).toBe(0);
  });

  test('keeps what was watched while a deleted copy is downloaded again, and while that is undone', async () => {
    await finished(openOmnarr().actions.download(title('pilot')));
    await until(() => expect([...phone.records.values()].map(({ finishedAt }) => typeof finishedAt)).toEqual(['number']));
    for (const offline of opened) offline.stop();
    phone.videos.clear();
    const { offline, statusOf } = openOmnarr();
    await until(() => expect(statusOf()).toEqual({ name: 'cleared' }));
    const [[key]] = [...phone.records] as [[string, OfflineRecord]];
    const watchOnPhone = () => phone.records.get(key)?.watch;
    const stopsAt = (resumeSeconds: number) => phone.records.set(key, { ...phone.records.get(key)!, watch: { watched: false, resumeSeconds } });

    server.reachable = false;
    const asked = server.linksAsked;
    const starting = offline.start(title('pilot'));
    await until(() => expect(server.linksAsked).toBe(asked + 1));
    stopsAt(900);
    server.comesBack();
    const started = await starting;
    expect(watchOnPhone()).toEqual({ watched: false, resumeSeconds: 900 });
    stopsAt(1200);
    if ('undo' in started) await started.undo();
    expect(statusOf()).toEqual({ name: 'cleared' });
    expect(watchOnPhone()).toEqual({ watched: false, resumeSeconds: 1200 });
  });

  test('says "Starting" until the refused download is gone again', async () => {
    phone.quotaBytes = 5 * MIB;
    const { offline, actions, asked } = openOmnarr();
    const listedWhileStarting: boolean[] = [];
    const stopWatching = watch(
      offline.downloads,
      (downloads) => {
        if (downloads.length > 0) listedWhileStarting.push(actions.isStarting(PILOT));
      },
      { flush: 'sync' },
    );
    await finished(actions.download(title('pilot')));
    stopWatching();
    expect(new Set(listedWhileStarting)).toEqual(new Set([true]));
    expect(offline.downloads.value).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  test('tells the second of two quick taps in its own place, without a dialog', async () => {
    server.stallsAfterBytes = 10 * MIB;
    const { offline, actions, asked, statusOf } = openOmnarr();
    const taps = [actions.download(title('pilot')), actions.download(title('second'))];
    await finished(Promise.all(taps).then(() => undefined));
    phone.quotaBytes = 5 * MIB;
    await offline.remove(PILOT);
    await until(() => expect(statusOf(SECOND)).toEqual({ name: 'stopped', reason: 'noSpaceToStart' }));
    expect(asked).toEqual([]);
  });

  test('tells a download that waited in its own place, and asks only once it is tried again', async () => {
    server.stallsAfterBytes = 10 * MIB;
    const { offline, actions, asked, statusOf } = openOmnarr();
    await finished(actions.download(title('pilot')));
    await finished(actions.download(title('second')));
    phone.quotaBytes = 5 * MIB;
    await offline.remove(PILOT);
    await until(() => expect(statusOf(SECOND)).toEqual({ name: 'stopped', reason: 'noSpaceToStart' }));
    expect(asked).toEqual([]);

    await finished(actions.tryAgain(SECOND));
    expect(asked).toEqual([{ title: 'Not enough space on this phone', text: 'This download needs 20 MB.', buttons: ['Close'] }]);
    expect(statusOf(SECOND)).toEqual({ name: 'stopped', reason: 'noSpaceToStart' });
  });
});

test('Cancel asks only once something is stored, and "Keep downloading" keeps it', async () => {
  server.stallsAfterBytes = 10 * MIB;
  const { offline, actions, asked } = openOmnarr({ answers: [false, true] });
  await finished(actions.download(title('pilot')));
  await finished(actions.download(title('second')));
  await until(() => expect(offline.downloads.value[0]?.storedBytes).toBeGreaterThan(0));

  await finished(actions.leave(SECOND));
  expect(asked).toEqual([]);
  await finished(actions.leave(PILOT));
  expect(asked.map((dialog) => dialog.title)).toEqual(['Stop this download?']);
  expect(phone.records.size).toBe(1);
  await finished(actions.leave(PILOT));
  await until(() => expect(phone.records.size).toBe(0));
});

const DOWNLOADING: OfflineStatus = { name: 'downloading' };
const WAITING: OfflineStatus = { name: 'waiting' };

describe('what a download says', () => {
  test('never 100% before it is on this phone, and the stored part in the unit of the whole', () => {
    const said = [0, 40_000_000, 470_000_000, 1_099_999_999, 1_100_000_000].map((storedBytes) => {
      const { percent, line } = viewOf(downloadOf('pilot', DOWNLOADING, storedBytes), NOBODY_ELSE);
      return [percent, line];
    });
    expect(said).toEqual([
      [0, '0 MB of 1.1 GB · 720p'],
      [3, '40 MB of 1.1 GB · 720p'],
      [42, '0.5 of 1.1 GB · 720p'],
      [99, '1.1 of 1.1 GB · 720p'],
      [99, '1.1 of 1.1 GB · 720p'],
    ]);
  });

  test('no "0.0 GB" when the whole only rounds to 1.0 GB', () => {
    expect(viewOf(downloadOf('pilot', DOWNLOADING, 40_000_000, 999_700_000), NOBODY_ELSE).line).toBe('40 MB of 1.0 GB · 720p');
  });

  test('only the height when the size is unknown', () => {
    const { percent, bar, line } = viewOf(downloadOf('pilot', DOWNLOADING, 5_000_000, 0), NOBODY_ELSE);
    expect({ percent, bar, line }).toEqual({ percent: undefined, bar: undefined, line: '720p' });
  });

  test('progress at most once a second, any other change at once', async () => {
    const downloads = shallowRef<readonly OfflineDownload[]>([downloadOf('pilot', DOWNLOADING, 0)]);
    const scope = effectScope();
    const shown = scope.run(() => steadyDownloads(downloads))!;
    let changes = 0;
    scope.run(() => watch(shown, () => (changes += 1), { flush: 'sync' }));
    for (let stored = 1; stored <= 30; stored++) {
      downloads.value = [downloadOf('pilot', DOWNLOADING, stored)];
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(changes).toBeLessThanOrEqual(3);
    expect(changes).toBeGreaterThanOrEqual(2);
    downloads.value = [downloadOf('pilot', { name: 'noConnection' }, 30)];
    expect(shown.value[0]?.status.name).toBe('noConnection');
    scope.stop();
  });

  test('"Waiting" only while another one is before it', () => {
    const shownAs = (...statuses: OfflineStatus[]) =>
      steadyDownloads(shallowRef(statuses.map((status, index) => downloadOf(`unit${index}`, status, 0)))).value.map(({ status }) => status.name);
    expect(shownAs(WAITING, WAITING)).toEqual(['downloading', 'waiting']);
    expect(shownAs(WAITING, DOWNLOADING)).toEqual(['waiting', 'downloading']);
  });
});
