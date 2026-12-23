import type { UnitId } from '~/lib/offline/record';
import { entryInPlaceOf } from '~/lib/offlineList';

type EntryList = {
  shownIds: Readonly<Ref<readonly UnitId[]>>;
  list: Readonly<Ref<HTMLElement | null>>;
  heading: Readonly<Ref<HTMLElement | null>>;
};

type Held = { unitId: UnitId | undefined; control: Element; isLost: boolean };

const DIALOG_BACKDROP = '[data-slot="overlay"]';
const OPENED_FROM_ENTRY = `[role="dialog"], [role="menu"], ${DIALOG_BACKDROP}`;

function isFocusNowhere(): boolean {
  const focused = document.activeElement;
  return !focused || focused === document.body || focused.matches(':disabled');
}

function focusInView(element: HTMLElement): void {
  element.focus({ preventScroll: true });
  if (element.matches(':focus-visible')) element.scrollIntoView({ block: 'nearest' });
}

export function useEntryFocus({ shownIds, list, heading }: EntryList): void {
  let held: Held | undefined;

  const entries = () => [...(list.value?.querySelectorAll('li') ?? [])];

  function hold(target: Element): void {
    const index = entries().findIndex((entry) => entry.contains(target));
    held = index < 0 ? undefined : { unitId: shownIds.value[index], control: target.closest('button, a, li') ?? target, isLost: false };
  }

  function followUser({ target }: Event): void {
    if (target instanceof Element && !target.closest(OPENED_FROM_ENTRY)) hold(target);
  }

  function restore(changes: MutationRecord[]): void {
    if (!held) return;
    const { control, unitId } = held;
    held.isLost ||= control.matches(':disabled') || changes.some(({ removedNodes }) => [...removedNodes].some((node) => node.contains(control)));
    if (!held.isLost || !isFocusNowhere()) return;
    const target = entries()[shownIds.value.findIndex((shown) => shown === unitId)] ?? heading.value;
    if (!target) return;
    focusInView(target);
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
    for (const type of ['focusin', 'click']) document.addEventListener(type, followUser, { capture: true, signal: leaving.signal });
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['disabled'] });
  });
  onBeforeUnmount(() => {
    leaving.abort();
    observer.disconnect();
  });
}
