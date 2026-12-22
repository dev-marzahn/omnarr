import {
  classifyTvKey,
  createRepeatGate,
  type FocusTarget,
  type FocusZone,
  isDirectionKey,
  moveWithinZone,
  preferredItemId,
  recoverFocus,
  shouldHandleTvKeyDown,
  type TvDirection,
  type TvKey,
} from '~/lib/focus';

const menuCloseCallbacks = new Map<symbol, () => void>();
let activeMenuOwner: symbol | null = null;

export type TvMenuController = {
  open: Ref<boolean>;
  openMenu: (onClose?: () => void) => void;
  closeMenu: () => void;
};

export function useTvMenu(): TvMenuController {
  const open = useState<boolean>('tv-menu-open', () => false);
  const owner = Symbol('tv-menu');

  onScopeDispose(() => {
    menuCloseCallbacks.delete(owner);
    if (activeMenuOwner === owner) activeMenuOwner = null;
  });

  function openMenu(onClose?: () => void) {
    if (onClose) menuCloseCallbacks.set(owner, onClose);
    else menuCloseCallbacks.delete(owner);
    activeMenuOwner = owner;
    open.value = true;
  }

  function closeMenu() {
    open.value = false;
    const current = activeMenuOwner;
    activeMenuOwner = null;
    const cb = current ? menuCloseCallbacks.get(current) : undefined;
    if (current) menuCloseCallbacks.delete(current);
    if (cb) void nextTick(cb);
  }

  return { open, openMenu, closeMenu };
}

export function useTvFocusMemory() {
  return useState<Record<string, FocusTarget>>('tv-route-focus-memory', () => ({}));
}

export function isEditingText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function scrollTvElementIntoView(element: HTMLElement, block: ScrollLogicalPosition = 'nearest', inline: ScrollLogicalPosition = 'nearest') {
  if (typeof element.scrollIntoView !== 'function') return;
  element.scrollIntoView({
    behavior: prefersReducedMotion() ? 'instant' : 'smooth',
    block,
    inline,
  });
}

export type FocusScopeOptions = {
  active: MaybeRefOrGetter<boolean>;
  zones: MaybeRefOrGetter<readonly FocusZone[]>;
  container?: Ref<HTMLElement | null>;
  initial?: () => FocusTarget | undefined;
  onEdge?: (zoneId: string, itemId: string, direction: TvDirection) => FocusTarget | 'handled' | undefined;
  onSelect?: (zoneId: string, itemId: string, element: HTMLElement | null) => boolean | void;
  onBack?: (zoneId: string | undefined, itemId: string | undefined) => boolean;
  onMediaKey?: (key: Exclude<TvKey, TvDirection | 'select' | 'back'>, zoneId: string | undefined, itemId: string | undefined) => boolean | void;
  onAnyKey?: (key: TvKey, held: boolean) => void;
  onFocusChange?: (zoneId: string, itemId: string, element: HTMLElement) => void;
};

export function useFocusScope(options: FocusScopeOptions) {
  const { $heldKeys } = useNuxtApp();
  const memory = ref<Record<string, string>>({});
  const focusedZoneId = ref<string>();
  const focusedItemId = ref<string>();
  const focusedIndex = ref(0);
  const focusedZoneIndex = ref(0);
  const elements = new Map<string, HTMLElement>();
  const targetByElement = new WeakMap<HTMLElement, FocusTarget>();
  const repeatGate = createRepeatGate();
  let pressedElement: HTMLElement | null = null;
  let observer: MutationObserver | null = null;

  const keyFor = (zoneId: string, itemId: string) => `${zoneId}::${itemId}`;

  function setFocused(target: FocusTarget, zoneIndex: number, itemIndex: number) {
    focusedZoneId.value = target.zoneId;
    focusedItemId.value = target.itemId;
    focusedIndex.value = itemIndex;
    focusedZoneIndex.value = zoneIndex;
    memory.value = { ...memory.value, [target.zoneId]: target.itemId };
  }

  function register(zoneId: string, itemId: string, el: Element | ComponentPublicInstance | null) {
    const key = keyFor(zoneId, itemId);
    const node = el instanceof HTMLElement ? el : el && '$el' in el && el.$el instanceof HTMLElement ? el.$el : null;
    if (node) {
      elements.set(key, node);
      targetByElement.set(node, { zoneId, itemId });
    } else {
      elements.delete(key);
    }
  }

  function focusTarget(target: FocusTarget): boolean {
    const zones = toValue(options.zones);
    const zoneIndex = zones.findIndex((zone) => zone.id === target.zoneId);
    const zone = zones[zoneIndex];
    if (!zone) return false;
    const itemIndex = zone.items.findIndex((item) => item.id === target.itemId && !item.disabled);
    if (itemIndex === -1) return false;
    const el = elements.get(keyFor(target.zoneId, target.itemId));
    if (!el || !el.isConnected) return false;

    setFocused(target, zoneIndex, itemIndex);
    el.focus({ preventScroll: true });
    options.onFocusChange?.(target.zoneId, target.itemId, el);
    return true;
  }

  function focusZone(zoneId: string, explicitItemId?: string): boolean {
    const zones = toValue(options.zones);
    const zone = zones.find((candidate) => candidate.id === zoneId);
    if (!zone) return false;
    const itemId = preferredItemId(zone, memory.value, explicitItemId);
    return itemId ? focusTarget({ zoneId: zone.id, itemId }) : false;
  }

  function connectedZones(): FocusZone[] {
    return toValue(options.zones)
      .map((zone) => ({
        ...zone,
        items: zone.items.filter((item) => {
          const el = elements.get(keyFor(zone.id, item.id));
          return Boolean(el && el.isConnected);
        }),
      }))
      .filter((zone) => zone.items.length > 0);
  }

  function ensureFocus() {
    if (!toValue(options.active)) return;
    const liveZones = connectedZones();
    if (liveZones.length === 0) return;

    const activeEl = typeof document === 'undefined' ? null : document.activeElement;
    if (focusedZoneId.value && focusedItemId.value) {
      const currentEl = elements.get(keyFor(focusedZoneId.value, focusedItemId.value));
      const zone = liveZones.find((z) => z.id === focusedZoneId.value);
      const stillValid = zone?.items.some((i) => i.id === focusedItemId.value && !i.disabled);
      if (stillValid && currentEl && currentEl.isConnected && activeEl === currentEl) return;
    }

    if (!focusedZoneId.value && options.initial) {
      const initial = options.initial();
      if (initial && focusTarget(initial)) return;
    }

    const recovered = recoverFocus(liveZones, focusedZoneId.value, focusedItemId.value, focusedIndex.value, memory.value, focusedZoneIndex.value);
    if (recovered) focusTarget(recovered);
  }

  function clearPressed() {
    if (pressedElement) {
      delete pressedElement.dataset.tvPressed;
      pressedElement = null;
    }
  }

  function select({ zoneId, itemId }: FocusTarget) {
    const el = elements.get(keyFor(zoneId, itemId)) ?? null;
    if (el) {
      el.dataset.tvPressed = 'true';
      pressedElement = el;
    }
    const handled = options.onSelect?.(zoneId, itemId, el);
    if (!handled && el) el.click();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!toValue(options.active)) return;
    const editing = isEditingText(event.target);
    if (!shouldHandleTvKeyDown(event, editing)) return;
    const tvKey = classifyTvKey(event.key);
    if (!tvKey) return;

    options.onAnyKey?.(tvKey, $heldKeys.isHeld(event));

    if (isDirectionKey(tvKey)) {
      if (!repeatGate.allow(event.key, event.repeat)) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      const zones = toValue(options.zones);
      const currentZone = zones.find((zone) => zone.id === focusedZoneId.value);
      if (!currentZone || !focusedItemId.value) {
        ensureFocus();
        return;
      }
      const nextInZone = moveWithinZone(currentZone, focusedItemId.value, tvKey);
      if (nextInZone) {
        focusTarget({ zoneId: currentZone.id, itemId: nextInZone });
        return;
      }
      const edge = options.onEdge?.(currentZone.id, focusedItemId.value, tvKey);
      if (edge && edge !== 'handled') focusTarget(edge);
      return;
    }

    if (tvKey === 'select') {
      if (editing) return;
      event.preventDefault();
      if ($heldKeys.isHeld(event)) return;
      if (focusedZoneId.value && focusedItemId.value) select({ zoneId: focusedZoneId.value, itemId: focusedItemId.value });
      return;
    }

    if (tvKey === 'back') {
      const handled = options.onBack?.(focusedZoneId.value, focusedItemId.value) ?? false;
      if (handled) event.preventDefault();
      return;
    }

    if (options.onMediaKey) {
      const handled = options.onMediaKey(tvKey, focusedZoneId.value, focusedItemId.value);
      if (handled) event.preventDefault();
    }
  }

  function onKeyUp(event: KeyboardEvent) {
    repeatGate.reset(event.key);
    const tvKey = classifyTvKey(event.key);
    if (tvKey === 'select') clearPressed();
  }

  function onFocusIn(event: FocusEvent) {
    if (!toValue(options.active)) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const found = targetByElement.get(target);
    if (!found) return;
    const zones = toValue(options.zones);
    const zoneIndex = zones.findIndex((z) => z.id === found.zoneId);
    const zone = zones[zoneIndex];
    const itemIndex = zone?.items.findIndex((i) => i.id === found.itemId) ?? -1;
    if (zone && itemIndex !== -1) setFocused(found, zoneIndex, itemIndex);
  }

  watch(
    () => [toValue(options.active), toValue(options.zones)] as const,
    () => {
      void nextTick(ensureFocus);
    },
    { immediate: true, deep: true },
  );

  onMounted(() => {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('blur', clearPressed);

    const root = options.container?.value ?? document.body;
    if (typeof MutationObserver === 'function' && root) {
      observer = new MutationObserver(() => {
        if (!toValue(options.active)) return;
        const activeEl = document.activeElement;
        if (!activeEl || activeEl === document.body || !activeEl.isConnected) {
          void nextTick(ensureFocus);
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }
    void nextTick(ensureFocus);
  });

  onBeforeUnmount(() => {
    clearPressed();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('focusin', onFocusIn);
    window.removeEventListener('blur', clearPressed);
    observer?.disconnect();
    observer = null;
  });

  return {
    focusedZoneId: readonly(focusedZoneId),
    focusedItemId: readonly(focusedItemId),
    memory,
    register,
    focusTarget,
    focusZone,
    ensureFocus,
    select,
  };
}
