import { hideNoticeForSession, readHiddenNoticeSession, showWatchImportNotice, WATCH_IMPORT_NOTICE_STORAGE_KEY } from '~/lib/watchImport';

function browserLocalStorage(): Storage | null {
  return import.meta.client ? window.localStorage : null;
}

export function useWatchImportNotice() {
  const route = useRoute();
  const role = useRole();
  const { $auth } = useNuxtApp();
  const session = $auth.useSession();
  const { status, refreshNow } = useWatchImportStatus();

  useWatchImportInspect(status, refreshNow, { onOpen: false });

  const sessionId = computed(() => session.value.data?.session?.id);
  const hiddenSessionId = useState<string | null>('watch-import-notice-hidden', () => readHiddenNoticeSession(browserLocalStorage()));

  const hidden = computed(() => Boolean(sessionId.value && hiddenSessionId.value === sessionId.value));
  const visible = computed(() => showWatchImportNotice(status.value, hidden.value, route.path, role.value));

  function hideForSession() {
    if (hideNoticeForSession(browserLocalStorage(), sessionId.value)) {
      hiddenSessionId.value = sessionId.value ?? null;
    }
  }

  onMounted(() => {
    hiddenSessionId.value = readHiddenNoticeSession(browserLocalStorage());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === WATCH_IMPORT_NOTICE_STORAGE_KEY) {
        hiddenSessionId.value = readHiddenNoticeSession(browserLocalStorage());
      }
    };
    window.addEventListener('storage', onStorage);
    onBeforeUnmount(() => window.removeEventListener('storage', onStorage));
  });

  return {
    visible,
    hideForSession,
  };
}
