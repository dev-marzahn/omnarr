import type { UnitId } from '~/lib/offline/record';
import { entryInPlaceOf } from '~/lib/offlineList';

type EntryList = {
  shownIds: Readonly<Ref<readonly UnitId[]>>;
  list: Readonly<Ref<HTMLElement | null>>;
  heading: Readonly<Ref<HTMLElement | null>>;
};

type Held = { unitId: UnitId | undefined; control: Element; isLost: boolean };

const DIALOG = '[role="dialog"]';
const DIALOG_BACKDROP = '[data-slot="overlay"]';
const OPENED_FROM_ENTRY = `${DIALOG}, [role="menu"], ${DIALOG_BACKDROP}`;

function isFocusNowhere(): boolean {
  const focused = document.activeElement;
  return !focused || focused === document.body || focused.matches(':disabled');
}

const isFocusOnMenuButton = (): boolean => document.activeElement?.matches('[aria-haspopup="menu"]') ?? false;

function focusInView(element: HTMLElement, focusVisible: boolean): void {
  element.focus({ preventScroll: true, focusVisible });
  if (element.matches(':focus-visible')) element.scrollIntoView({ block: 'nearest' });
}

export function useEntryFocus({ shownIds, list, heading }: EntryList): void {
  let held: Held | undefined;
  let usesKeys = false;

  const entries = () => [...(list.value?.querySelectorAll('li') ?? [])];

  function hold(target: Element): void {
    const index = entries().findIndex((entry) => entry.contains(target));
    held = index < 0 ? undefined : { unitId: shownIds.value[index], control: target.closest('button, a, li') ?? target, isLost: false };
  }

  function followUser({ target }: Event): void {
    if (target instanceof Element && !target.closest(OPENED_FROM_ENTRY)) hold(target);
  }

  function followInput({ type }: Event): void {
    usesKeys = type === 'keydown';
  }

  function restore(changes: MutationRecord[]): void {
    if (!held) return;
    const { control, unitId } = held;
    const removed = changes.flatMap(({ removedNodes }) => [...removedNodes]);
    const isDialogClosed = removed.some((node) => node instanceof Element && node.matches(DIALOG));
    held.isLost ||= control.matches(':disabled') || removed.some((node) => node.contains(control));
    const needsEntry = isDialogClosed ? isFocusNowhere() || isFocusOnMenuButton() : held.isLost && isFocusNowhere();
    if (!needsEntry) return;
    const target = entries()[shownIds.value.findIndex((shown) => shown === unitId)] ?? heading.value;
    if (!target) return;
    focusInView(target, usesKeys);
    hold(target);
  }

  watch(
    shownIds,
    (now, before) => {
      if (held?.unitId) held.unitId = entryInPlaceOf(held.unitId, before, now);
    },
    { flush: 'post' },
  );

  const leaving = new AbortController();
  const observer = new MutationObserver(restore);
  onMounted(() => {
    const whileHere = { capture: true, signal: leaving.signal };
    for (const type of ['focusin', 'click']) document.addEventListener(type, followUser, whileHere);
    for (const type of ['keydown', 'pointerdown']) document.addEventListener(type, followInput, whileHere);
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['disabled'] });
  });
  onBeforeUnmount(() => {
    leaving.abort();
    observer.disconnect();
  });
}
