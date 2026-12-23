import type { PlayerUnitRow } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import type { OfflineDownload, OfflineStatus } from '../lib/offline/downloads';
import { entryInPlaceOf, entryLook, entryMenu, newlyFinished, offlineGroups } from '../lib/offlineList';
import { viewOf } from '../lib/offlineLooks';
import { downloadOf, title, unitId } from './offlineFakes';

const FAILED: OfflineStatus = { name: 'stopped', reason: 'failed' };
const HALF = 550_000_000;
const NOTHING_USED = { ownBytes: 0, othersBytes: 0 };

const inLibrary = (state: PlayerUnitRow['state']): PlayerUnitRow => ({
  unitId: unitId('pilot'),
  kind: 'episode',
  durationSeconds: 2700,
  watch: { watched: false, resumeSeconds: 1200 },
  state,
});

const shownIn = (downloads: OfflineDownload[]) =>
  offlineGroups(downloads).map((group) => [group.title, ...group.downloads.map((download) => download.title.unitId)]);

describe('the list "On this phone"', () => {
  test('the running one is first, then the others in line, a failed one in its place', () => {
    const downloads = [
      downloadOf('failed', FAILED, HALF),
      downloadOf('running', { name: 'noConnection' }, HALF),
      downloadOf('next', { name: 'waiting' }, 0),
      downloadOf('gone', { name: 'stopped', reason: 'gone' }, 0),
      downloadOf('last', { name: 'waiting' }, 0),
    ];
    expect(shownIn(downloads)).toEqual([['Downloading', 'running', 'failed', 'next', 'gone', 'last']]);
  });

  test('the latest to finish is first, one the phone deleted among them', () => {
    const downloads = [
      { ...downloadOf('retried', { name: 'finished' }, HALF), finishedAt: 3 },
      { ...downloadOf('first', { name: 'finished' }, HALF), finishedAt: 1 },
      { ...downloadOf('deleted', { name: 'cleared' }, HALF), finishedAt: 2 },
    ];
    expect(shownIn(downloads)).toEqual([['Finished', 'retried', 'deleted', 'first']]);
  });

  test('says that one finished only when it did so just now, not when the list opens', () => {
    const running = downloadOf('pilot', { name: 'downloading' }, HALF);
    const done = downloadOf('pilot', { name: 'finished' }, HALF);
    expect(newlyFinished([done], [running])).toBe(done);
    expect(newlyFinished([done], [])).toBeUndefined();
    expect(newlyFinished([done], [done])).toBeUndefined();
  });

  test.each([
    ['moved to the end', ['b', 'c', 'a'], 'a'],
    ['removed', ['b', 'c'], 'b'],
    ['removed together with the next one', ['c'], 'c'],
    ['removed with all the others', [], undefined],
  ])('who gets the focus of an entry that is %s', (_case, now, focused) => {
    expect(entryInPlaceOf(unitId('a'), ['a', 'b', 'c'].map(unitId), now.map(unitId))).toBe(focused);
  });

  test('the entry above gets the focus of the last one when that is removed', () => {
    expect(entryInPlaceOf(unitId('c'), ['a', 'b', 'c'].map(unitId), ['a', 'b'].map(unitId))).toBe('b');
  });

  test.each([
    ['plays from the server too', inLibrary({ name: 'playable' }), [['Go to episode', 'Mark as watched'], ['Remove from this phone']]],
    ['has lost its file there', inLibrary({ name: 'comingSoon' }), [['Go to episode'], ['Remove from this phone']]],
    ['left the library', null, [['Remove from this phone']]],
    ['the server has not answered for yet', undefined, [['Remove from this phone']]],
  ] satisfies [string, PlayerUnitRow | null | undefined, string[][]][])('the menu of a title that %s', (_case, unit, labels) => {
    const menu = entryMenu(
      title('pilot'),
      unit,
      () => ({ label: 'Mark as watched', icon: '' }),
      () => undefined,
    );
    expect(menu.map((group) => group.map(({ label }) => label))).toEqual(labels);
  });

  test.each([
    ['finished', { name: 'finished' }, 'entry', '720p · 1.1 GB · 25 min left', []],
    ['deleted by the phone', { name: 'cleared' }, 'picture', undefined, ['Download again', 'Remove']],
    ['failed', FAILED, 'nowhere', '0.6 of 1.1 GB · 720p', ['Try again', 'Cancel']],
    ['gone from the server', { name: 'stopped', reason: 'gone' }, 'nowhere', "This isn't on the server anymore.", ['OK']],
    ['under way', { name: 'downloading' }, 'nowhere', '0.6 of 1.1 GB · 720p', []],
  ] satisfies [string, OfflineStatus, string, string | undefined, string[]][])('one %s offers what fits', (_case, status, playsFrom, facts, buttons) => {
    const look = entryLook(viewOf(downloadOf('pilot', status, HALF), NOTHING_USED), inLibrary({ name: 'playable' }), false);
    expect({ playsFrom: look.playsFrom, facts: look.facts, buttons: look.buttons.map(({ label }) => label) }).toEqual({ playsFrom, facts, buttons });
  });

  test.each([
    ['cut off half way', { name: 'noConnection' }, HALF, '0.6 of 1.1 GB · 720p'],
    ['failed half way', FAILED, HALF, '0.6 of 1.1 GB · 720p'],
    ['failed with nothing stored', FAILED, 0, '720p · 1.1 GB'],
    ['waiting', { name: 'waiting' }, 0, '720p · 1.1 GB'],
  ] satisfies [string, OfflineStatus, number, string][])('one %s says how much there is, not what comes next', (_case, status, storedBytes, line) => {
    expect(viewOf(downloadOf('pilot', status, storedBytes), NOTHING_USED).listLine).toBe(line);
  });
});
