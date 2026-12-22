export type TvDirection = 'up' | 'down' | 'left' | 'right';
export type TvKey = TvDirection | 'select' | 'back' | 'playPause' | 'play' | 'pause' | 'rewind' | 'fastForward';

export const REPEAT_INITIAL_DELAY_MS = 400;
export const REPEAT_INTERVAL_MS = 125;

const KEY_MAP: Record<string, TvKey> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'select',
  Select: 'select',
  Escape: 'back',
  Backspace: 'back',
  BrowserBack: 'back',
  GoBack: 'back',
  MediaPlayPause: 'playPause',
  MediaPlay: 'play',
  MediaPause: 'pause',
  MediaRewind: 'rewind',
  MediaFastForward: 'fastForward',
};

export const classifyTvKey = (key: string): TvKey | null => KEY_MAP[key] ?? null;

export const isDirectionKey = (key: TvKey): key is TvDirection => key === 'up' || key === 'down' || key === 'left' || key === 'right';

export function shouldHandleTvKeyDown(event: { defaultPrevented: boolean; key: string }, editingText: boolean): boolean {
  if (event.defaultPrevented) return false;
  if (editingText && (event.key === 'Escape' || event.key === 'Backspace' || event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    return false;
  }
  return true;
}

export type RepeatGate = {
  allow: (key: string, held: boolean, now?: number) => boolean;
  reset: (key?: string) => void;
};

export function createRepeatGate(initialDelayMs = REPEAT_INITIAL_DELAY_MS, intervalMs = REPEAT_INTERVAL_MS): RepeatGate {
  const pressedAt = new Map<string, number>();
  const lastAllowedAt = new Map<string, number>();

  return {
    allow(key, held, now = Date.now()) {
      if (!held) {
        pressedAt.set(key, now);
        lastAllowedAt.set(key, now);
        return true;
      }
      const started = pressedAt.get(key);
      if (started === undefined) {
        pressedAt.set(key, now);
        lastAllowedAt.set(key, now);
        return true;
      }
      if (now - started < initialDelayMs) return false;
      const previous = lastAllowedAt.get(key) ?? started;
      if (now - previous < intervalMs) return false;
      lastAllowedAt.set(key, now);
      return true;
    },
    reset(key) {
      if (key === undefined) {
        pressedAt.clear();
        lastAllowedAt.clear();
      } else {
        pressedAt.delete(key);
        lastAllowedAt.delete(key);
      }
    },
  };
}

type KeyPress = Pick<KeyboardEvent, 'key' | 'repeat'>;

export function createHeldKeys() {
  const down = new Set<string>();
  const held = new WeakSet<KeyPress>();

  return {
    keyDown(event: KeyPress) {
      if (event.repeat || down.has(event.key)) held.add(event);
      down.add(event.key);
    },
    keyUp: (event: Pick<KeyPress, 'key'>) => down.delete(event.key),
    letGo: () => down.clear(),
    isHeld: (event: KeyPress) => held.has(event),
  };
}

export type FocusItem = { id: string; disabled?: boolean };
export type FocusOrientation = 'horizontal' | 'vertical' | 'grid';
export type FocusZone = { id: string; orientation: FocusOrientation; columns?: number; items: readonly FocusItem[] };
export type FocusTarget = { zoneId: string; itemId: string };

export const firstEnabledId = (zone: FocusZone): string | undefined => zone.items.find((item) => !item.disabled)?.id;

export function nearestEnabledInRange(items: readonly FocusItem[], targetIndex: number, minIndex = 0, maxIndex = items.length - 1): string | undefined {
  if (items.length === 0 || minIndex > maxIndex) return undefined;
  const clamped = Math.max(minIndex, Math.min(maxIndex, targetIndex));
  if (!items[clamped]?.disabled) return items[clamped]?.id;
  for (let offset = 1; clamped - offset >= minIndex || clamped + offset <= maxIndex; offset++) {
    const after = clamped + offset;
    if (after <= maxIndex && !items[after]?.disabled) return items[after]?.id;
    const before = clamped - offset;
    if (before >= minIndex && !items[before]?.disabled) return items[before]?.id;
  }
  return undefined;
}

export function preferredFromItems(items: readonly FocusItem[], rememberedId?: string, explicitItemId?: string): string | undefined {
  if (explicitItemId) {
    const found = items.find((item) => item.id === explicitItemId && !item.disabled);
    if (found) return found.id;
  }
  if (rememberedId) {
    const found = items.find((item) => item.id === rememberedId && !item.disabled);
    if (found) return found.id;
  }
  return items.find((item) => !item.disabled)?.id;
}

export function preferredItemId(zone: FocusZone, memory: Record<string, string>, explicitItemId?: string): string | undefined {
  return preferredFromItems(zone.items, memory[zone.id], explicitItemId);
}

export function zoneTarget(zone: FocusZone, memory: Record<string, string>, explicitItemId?: string): FocusTarget | undefined {
  const itemId = preferredItemId(zone, memory, explicitItemId);
  return itemId ? { zoneId: zone.id, itemId } : undefined;
}

function stepLinear(items: readonly FocusItem[], fromIndex: number, delta: -1 | 1): string | undefined {
  for (let i = fromIndex + delta; i >= 0 && i < items.length; i += delta) {
    if (!items[i]?.disabled) return items[i]?.id;
  }
  return undefined;
}

export function moveWithinZone(zone: FocusZone, currentItemId: string, direction: TvDirection): string | undefined {
  const index = zone.items.findIndex((item) => item.id === currentItemId);
  if (index === -1) return undefined;

  if (zone.orientation === 'horizontal') {
    if (direction === 'left') return stepLinear(zone.items, index, -1);
    if (direction === 'right') return stepLinear(zone.items, index, 1);
    return undefined;
  }

  if (zone.orientation === 'vertical') {
    if (direction === 'up') return stepLinear(zone.items, index, -1);
    if (direction === 'down') return stepLinear(zone.items, index, 1);
    return undefined;
  }

  const columns = Math.max(1, zone.columns ?? 1);
  const row = Math.floor(index / columns);
  const col = index % columns;
  const rowStart = row * columns;
  const rowEnd = Math.min(zone.items.length - 1, rowStart + columns - 1);

  if (direction === 'left') {
    for (let i = index - 1; i >= rowStart; i--) {
      if (!zone.items[i]?.disabled) return zone.items[i]?.id;
    }
    return undefined;
  }
  if (direction === 'right') {
    for (let i = index + 1; i <= rowEnd; i++) {
      if (!zone.items[i]?.disabled) return zone.items[i]?.id;
    }
    return undefined;
  }
  if (direction === 'up') {
    for (let targetRow = row - 1; targetRow >= 0; targetRow--) {
      const start = targetRow * columns;
      const end = Math.min(zone.items.length - 1, start + columns - 1);
      const found = nearestEnabledInRange(zone.items, start + col, start, end);
      if (found) return found;
    }
    return undefined;
  }
  const totalRows = Math.ceil(zone.items.length / columns);
  for (let targetRow = row + 1; targetRow < totalRows; targetRow++) {
    const start = targetRow * columns;
    const end = Math.min(zone.items.length - 1, start + columns - 1);
    const found = nearestEnabledInRange(zone.items, Math.min(end, start + col), start, end);
    if (found) return found;
  }
  return undefined;
}

export function recoverFocus(
  zones: readonly FocusZone[],
  preferredZoneId: string | undefined,
  preferredItem: string | undefined,
  preferredIndex: number,
  memory: Record<string, string>,
  previousZoneIndex = 0,
): FocusTarget | undefined {
  if (zones.length === 0) return undefined;

  if (preferredZoneId) {
    const sameZone = zones.find((zone) => zone.id === preferredZoneId);
    if (sameZone) {
      if (preferredItem) {
        const exact = sameZone.items.find((item) => item.id === preferredItem && !item.disabled);
        if (exact) return { zoneId: sameZone.id, itemId: exact.id };
      }
      const nearest = nearestEnabledInRange(sameZone.items, preferredIndex);
      if (nearest) return { zoneId: sameZone.id, itemId: nearest };
    }
  }

  const startZone = Math.max(0, Math.min(zones.length - 1, previousZoneIndex));
  for (let offset = 0; startZone - offset >= 0 || startZone + offset < zones.length; offset++) {
    const after = startZone + offset;
    if (after < zones.length) {
      const itemId = preferredItemId(zones[after]!, memory);
      if (itemId) return { zoneId: zones[after]!.id, itemId };
    }
    const before = startZone - offset;
    if (offset > 0 && before >= 0) {
      const itemId = preferredItemId(zones[before]!, memory);
      if (itemId) return { zoneId: zones[before]!.id, itemId };
    }
  }
  return undefined;
}

export function seekStepForHold(heldMs: number): number {
  if (heldMs >= 3500) return 60;
  if (heldMs >= 1500) return 30;
  return 10;
}

export function formatSeekDelta(seconds: number): string {
  if (seconds === 0) return '0 s';
  return seconds > 0 ? `+${seconds} s` : `−${Math.abs(seconds)} s`;
}

export type HiddenPlayerAction =
  | 'seekBack'
  | 'seekForward'
  | 'togglePlayAndShow'
  | 'showControls'
  | 'hideControls'
  | 'skip'
  | 'ignoreHeldSelect'
  | 'leave'
  | null;

export type HiddenPlayerState = { keyHeld: boolean; controlsShown: boolean; skipLeads: boolean; loading: boolean; overlay: boolean; endScreen: boolean };

export function resolveHiddenPlayerKey(event: { defaultPrevented: boolean; key: string }, state: HiddenPlayerState): HiddenPlayerAction {
  if (event.defaultPrevented || state.overlay || state.endScreen) return null;
  const key = classifyTvKey(event.key);
  if (!key) return null;
  if (state.loading) return key === 'back' ? 'leave' : null;
  if (state.controlsShown && !state.skipLeads) return null;
  if (key === 'left' || key === 'rewind') return 'seekBack';
  if (key === 'right' || key === 'fastForward') return 'seekForward';
  if (key === 'playPause' || key === 'play' || key === 'pause') return 'togglePlayAndShow';
  if (key === 'up' || key === 'down') return 'showControls';
  if (key === 'back') return state.controlsShown ? 'hideControls' : 'leave';
  if (state.keyHeld) return 'ignoreHeldSelect';
  return state.skipLeads ? 'skip' : 'showControls';
}

export function tracksMenuEdge(
  zoneId: string,
  direction: TvDirection,
  activeAudioId: string | undefined,
  activeSubtitleId: string | undefined,
): FocusTarget | undefined {
  if (zoneId === 'audio' && direction === 'right' && activeSubtitleId) return { zoneId: 'subtitles', itemId: activeSubtitleId };
  if (zoneId === 'subtitles' && direction === 'left' && activeAudioId) return { zoneId: 'audio', itemId: activeAudioId };
  return undefined;
}
