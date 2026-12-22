import { isTvDocumentActive, isTvMode, isTvUserAgent, TV_STORAGE_KEY, type TvQueryInput, tvQueryOverride } from '~/lib/tv';

function readStoredTv(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(TV_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredTv(enabled: boolean) {
  if (typeof window === 'undefined') return;
  try {
    if (enabled) window.sessionStorage.setItem(TV_STORAGE_KEY, '1');
    else window.sessionStorage.removeItem(TV_STORAGE_KEY);
  } catch {
    return;
  }
}

function applyTvDocumentAttributes(active: boolean) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (active) {
    root.dataset.tv = 'true';
    if (!root.classList.contains('dark')) {
      root.classList.add('dark');
      root.dataset.tvDark = 'true';
    }
  } else {
    delete root.dataset.tv;
    if (root.dataset.tvDark === 'true') {
      root.classList.remove('dark');
      delete root.dataset.tvDark;
    }
  }
}

export function syncTvMode(query: TvQueryInput, path: string): boolean {
  const state = useState<boolean>('tv-mode', () => false);
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (!isTvUserAgent(userAgent)) {
    const override = tvQueryOverride(query);
    if (override !== undefined) writeStoredTv(override);
  }
  const enabled = isTvMode(userAgent, query, readStoredTv());
  state.value = enabled;
  const documentState = useTvDocumentState();
  documentState.value = isTvDocumentActive(enabled, path);
  applyTvDocumentAttributes(documentState.value);
  return enabled;
}

const useTvDocumentState = () => useState<boolean>('tv-document', () => false);

export const useTvDocument = (): Readonly<Ref<boolean>> => readonly(useTvDocumentState());

export function useTv(): Readonly<Ref<boolean>> {
  return readonly(useState<boolean>('tv-mode', () => false));
}
