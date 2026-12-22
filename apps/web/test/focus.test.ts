import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import {
  classifyTvKey,
  createHeldKeys,
  createRepeatGate,
  type FocusZone,
  formatSeekDelta,
  type HiddenPlayerState,
  moveWithinZone,
  preferredItemId,
  recoverFocus,
  resolveHiddenPlayerKey,
  seekStepForHold,
  shouldHandleTvKeyDown,
  tracksMenuEdge,
} from '../lib/focus';

const HIDDEN: HiddenPlayerState = { keyHeld: false, controlsShown: false, skipLeads: false, loading: false, overlay: false, endScreen: false };
const press = (key: string) => ({ defaultPrevented: false, key });

describe('classifyTvKey', () => {
  test('maps D-pad, Select, Back and media keys', () => {
    expect(classifyTvKey('ArrowUp')).toBe('up');
    expect(classifyTvKey('ArrowDown')).toBe('down');
    expect(classifyTvKey('ArrowLeft')).toBe('left');
    expect(classifyTvKey('ArrowRight')).toBe('right');
    expect(classifyTvKey('Enter')).toBe('select');
    expect(classifyTvKey('Select')).toBe('select');
    expect(classifyTvKey('Escape')).toBe('back');
    expect(classifyTvKey('Backspace')).toBe('back');
    expect(classifyTvKey('BrowserBack')).toBe('back');
    expect(classifyTvKey('MediaPlayPause')).toBe('playPause');
    expect(classifyTvKey('MediaRewind')).toBe('rewind');
    expect(classifyTvKey('MediaFastForward')).toBe('fastForward');
    expect(classifyTvKey('a')).toBeNull();
  });
});

describe('createRepeatGate', () => {
  test('allows initial press immediately, waits 400ms, then repeats every 125ms', () => {
    const gate = createRepeatGate(400, 125);
    expect(gate.allow('ArrowRight', false, 1000)).toBe(true);
    expect(gate.allow('ArrowRight', true, 1200)).toBe(false);
    expect(gate.allow('ArrowRight', true, 1399)).toBe(false);
    expect(gate.allow('ArrowRight', true, 1400)).toBe(true);
    expect(gate.allow('ArrowRight', true, 1480)).toBe(false);
    expect(gate.allow('ArrowRight', true, 1525)).toBe(true);
    gate.reset('ArrowRight');
    expect(gate.allow('ArrowRight', false, 1600)).toBe(true);
  });
});

describe('createHeldKeys', () => {
  test('a key pressed again before it was let go is held, also on an Android TV, which never marks a repeat', () => {
    const keys = createHeldKeys();
    const isHeld = (key: string, repeat = false) => {
      const event = { key, repeat };
      keys.keyDown(event);
      return keys.isHeld(event);
    };
    expect([isHeld('Enter'), isHeld('Enter'), isHeld('ArrowUp')]).toEqual([false, true, false]);
    keys.keyUp({ key: 'Enter' });
    expect([isHeld('Enter'), isHeld('ArrowUp')]).toEqual([false, true]);
    keys.letGo();
    expect([isHeld('Enter'), isHeld('ArrowUp'), isHeld('ArrowDown', true)]).toEqual([false, false, true]);
  });
});

describe('moveWithinZone', () => {
  test('moves horizontally, skips disabled items and does not wrap at edges', () => {
    const row: FocusZone = {
      id: 'row-1',
      orientation: 'horizontal',
      items: [{ id: 'a' }, { id: 'b', disabled: true }, { id: 'c' }],
    };
    expect(moveWithinZone(row, 'a', 'right')).toBe('c');
    expect(moveWithinZone(row, 'c', 'right')).toBeUndefined();
    expect(moveWithinZone(row, 'c', 'left')).toBe('a');
    expect(moveWithinZone(row, 'a', 'left')).toBeUndefined();
    expect(moveWithinZone(row, 'a', 'down')).toBeUndefined();
  });

  test('moves vertically along a menu without wrapping', () => {
    const menu: FocusZone = {
      id: 'menu',
      orientation: 'vertical',
      items: [{ id: 'home' }, { id: 'library' }, { id: 'signOut' }],
    };
    expect(moveWithinZone(menu, 'home', 'down')).toBe('library');
    expect(moveWithinZone(menu, 'library', 'down')).toBe('signOut');
    expect(moveWithinZone(menu, 'signOut', 'down')).toBeUndefined();
    expect(moveWithinZone(menu, 'home', 'up')).toBeUndefined();
    expect(moveWithinZone(menu, 'home', 'right')).toBeUndefined();
  });

  test('moves across a 6-column grid and stops at edges', () => {
    const grid: FocusZone = {
      id: 'grid',
      orientation: 'grid',
      columns: 6,
      items: Array.from({ length: 8 }, (_, index) => ({ id: `w${index}` })),
    };
    expect(moveWithinZone(grid, 'w0', 'left')).toBeUndefined();
    expect(moveWithinZone(grid, 'w0', 'up')).toBeUndefined();
    expect(moveWithinZone(grid, 'w0', 'right')).toBe('w1');
    expect(moveWithinZone(grid, 'w5', 'right')).toBeUndefined();
    expect(moveWithinZone(grid, 'w0', 'down')).toBe('w6');
    expect(moveWithinZone(grid, 'w4', 'down')).toBe('w7');
    expect(moveWithinZone(grid, 'w6', 'left')).toBeUndefined();
    expect(moveWithinZone(grid, 'w7', 'up')).toBe('w1');
  });
});

describe('preferredItemId and recoverFocus', () => {
  test('restores the last focused item in a row or falls back to the first enabled item', () => {
    const row: FocusZone = {
      id: 'row-2',
      orientation: 'horizontal',
      items: [{ id: 'a', disabled: true }, { id: 'b' }, { id: 'c' }],
    };
    expect(preferredItemId(row, { 'row-2': 'c' })).toBe('c');
    expect(preferredItemId(row, { 'row-2': 'a' })).toBe('b');
    expect(preferredItemId(row, { 'row-2': 'gone' })).toBe('b');
    expect(preferredItemId(row, {}, 'c')).toBe('c');
    expect(preferredItemId(row, {}, 'a')).toBe('b');
  });

  test('ignores already-handled keydown events and text-editing Escape/Backspace/Left/Right', () => {
    expect(shouldHandleTvKeyDown({ defaultPrevented: true, key: 'Escape' }, false)).toBe(false);
    expect(shouldHandleTvKeyDown({ defaultPrevented: false, key: 'Escape' }, false)).toBe(true);
    expect(shouldHandleTvKeyDown({ defaultPrevented: false, key: 'Escape' }, true)).toBe(false);
    expect(shouldHandleTvKeyDown({ defaultPrevented: false, key: 'Backspace' }, true)).toBe(false);
    expect(shouldHandleTvKeyDown({ defaultPrevented: false, key: 'ArrowLeft' }, true)).toBe(false);
    expect(shouldHandleTvKeyDown({ defaultPrevented: false, key: 'ArrowDown' }, true)).toBe(true);
  });

  test('recovers focus to the nearest item when the focused item is removed', () => {
    const zones: FocusZone[] = [
      { id: 'row-1', orientation: 'horizontal', items: [{ id: 'a' }, { id: 'c' }] },
      { id: 'row-2', orientation: 'horizontal', items: [{ id: 'x' }] },
    ];
    expect(recoverFocus(zones, 'row-1', 'b', 1, {})).toEqual({ zoneId: 'row-1', itemId: 'c' });
    expect(recoverFocus(zones, 'row-1', 'removed', 5, {})).toEqual({ zoneId: 'row-1', itemId: 'c' });
  });

  test('recovers focus to the nearest surviving zone when a whole row disappears', () => {
    const zones: FocusZone[] = [{ id: 'row-2', orientation: 'horizontal', items: [{ id: 'x' }, { id: 'y' }] }];
    expect(recoverFocus(zones, 'row-1', 'a', 0, { 'row-2': 'y' }, 0)).toEqual({ zoneId: 'row-2', itemId: 'y' });
  });
});

describe('seek helpers', () => {
  test('accelerates seek step as a key is held and formats signed deltas', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 1499 }), (ms) => {
        expect(seekStepForHold(ms)).toBe(10);
      }),
    );
    await fc.assert(
      fc.property(fc.integer({ min: 1500, max: 3499 }), (ms) => {
        expect(seekStepForHold(ms)).toBe(30);
      }),
    );
    await fc.assert(
      fc.property(fc.integer({ min: 3500, max: 30_000 }), (ms) => {
        expect(seekStepForHold(ms)).toBe(60);
      }),
    );
    expect(formatSeekDelta(10)).toBe('+10 s');
    expect(formatSeekDelta(-30)).toBe('−30 s');
    expect(formatSeekDelta(0)).toBe('0 s');
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 600 }), (seconds) => {
        const forward = formatSeekDelta(seconds);
        const backward = formatSeekDelta(-seconds);
        expect(forward.startsWith('+')).toBe(true);
        expect(forward.endsWith(' s')).toBe(true);
        expect(Number(forward.slice(1, -2))).toBe(seconds);
        expect(backward.startsWith('−')).toBe(true);
        expect(backward.endsWith(' s')).toBe(true);
        expect(Number(backward.slice(1, -2))).toBe(seconds);
      }),
    );
  });

  test('hidden player key resolver ignores defaultPrevented and shown controls regardless of listener order', () => {
    expect(resolveHiddenPlayerKey({ ...press('Escape'), defaultPrevented: true }, HIDDEN)).toBeNull();
    expect(resolveHiddenPlayerKey(press('Escape'), { ...HIDDEN, controlsShown: true })).toBeNull();
    expect(resolveHiddenPlayerKey(press('Escape'), HIDDEN)).toBe('leave');
    expect(resolveHiddenPlayerKey(press('ArrowRight'), HIDDEN)).toBe('seekForward');
    expect(resolveHiddenPlayerKey(press('Enter'), HIDDEN)).toBe('showControls');
  });

  test('while the skip button leads, Center skips and the other keys work as with the controls hidden, but Back hides the controls buffering brought up', () => {
    const actions = (state: HiddenPlayerState) =>
      ['Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'MediaPlayPause', 'Escape'].map((key) => resolveHiddenPlayerKey(press(key), state));
    const beforeBack = ['skip', 'showControls', 'showControls', 'seekBack', 'seekForward', 'togglePlayAndShow'];
    expect(actions({ ...HIDDEN, skipLeads: true })).toEqual([...beforeBack, 'leave']);
    expect(actions({ ...HIDDEN, skipLeads: true, controlsShown: true })).toEqual([...beforeBack, 'hideControls']);
  });

  test('a held Center neither skips nor brings the controls up', () => {
    expect(resolveHiddenPlayerKey(press('Enter'), { ...HIDDEN, keyHeld: true, skipLeads: true })).toBe('ignoreHeldSelect');
    expect(resolveHiddenPlayerKey(press('Enter'), { ...HIDDEN, keyHeld: true })).toBe('ignoreHeldSelect');
  });

  test('tracksMenuEdge moves between audio and subtitles columns with Left/Right when both exist', () => {
    expect(tracksMenuEdge('audio', 'right', 'audio-0', 'subtitle-off')).toEqual({ zoneId: 'subtitles', itemId: 'subtitle-off' });
    expect(tracksMenuEdge('subtitles', 'left', 'audio-1', 'subtitle-0')).toEqual({ zoneId: 'audio', itemId: 'audio-1' });
    expect(tracksMenuEdge('audio', 'right', 'audio-0', undefined)).toBeUndefined();
    expect(tracksMenuEdge('subtitles', 'left', undefined, 'subtitle-off')).toBeUndefined();
  });
});
