import type { PlayDto, PlayResult, PlaySubtitle, WatchResult } from '@omnarr/contracts';
import { computed, ref, shallowRef } from 'vue';

import { DROPPED_AFTER_MS, RENEW_BEFORE_EXPIRY_MS, SAVE_EVERY_MS, shownSubtitle } from './player';

export type PlayerScreen = 'loading' | 'playing' | 'dropped' | 'cantPlay' | 'notSetUp' | 'ended';
export type PlayerOverlay = Extract<PlayerScreen, 'dropped' | 'cantPlay' | 'notSetUp' | 'ended'>;

const OVERLAYS: ReadonlySet<PlayerScreen> = new Set<PlayerOverlay>(['dropped', 'cantPlay', 'notSetUp', 'ended']);
export const isOverlay = (screen: PlayerScreen): screen is PlayerOverlay => OVERLAYS.has(screen);

export type Playback = { fileUrl: string; subtitle?: PlaySubtitle; durationSeconds: number | null };

type MediaEvent = keyof HTMLMediaElementEventMap;

export interface PlayerVideo {
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly textTracks: ArrayLike<TextTrack>;
  play(): Promise<void>;
  pause(): void;
  addEventListener<K extends MediaEvent>(type: K, listener: (event: HTMLMediaElementEventMap[K]) => void): void;
  removeEventListener<K extends MediaEvent>(type: K, listener: (event: HTMLMediaElementEventMap[K]) => void): void;
}

export type PlayerLinks = {
  play: () => Promise<PlayResult | undefined>;
  savePosition: (seconds: number) => Promise<WatchResult | undefined>;
  streamUrl: (url: string) => string;
};

function listen<K extends MediaEvent>(video: PlayerVideo, type: K, listener: (event: HTMLMediaElementEventMap[K]) => void): () => void {
  video.addEventListener(type, listener);
  return () => video.removeEventListener(type, listener);
}

const cueText = (cues: TextTrackCueList | null): string =>
  Array.from(cues ?? [])
    .flatMap((cue) => (cue instanceof VTTCue ? [cue.getCueAsHTML().textContent ?? ''] : []))
    .join('\n');

const failedPlay: PlayResult = { error: 'notPlayable' };

export function playerSession(startAt: number, links: PlayerLinks) {
  const screen = ref<PlayerScreen>('loading');
  const playback = shallowRef<Playback>();
  const paused = ref(true);
  const buffering = ref(false);
  const currentTime = ref(startAt);
  const mediaDuration = ref<number>();
  const subtitlesOn = ref(true);
  const subtitleLine = ref('');
  const endedWatched = ref(false);
  const duration = computed(() => playback.value?.durationSeconds ?? mediaDuration.value ?? 0);

  let video: PlayerVideo | undefined;
  let pendingSeek = startAt;
  let playedSinceLink = false;
  let renewLinkAt = Infinity;
  let started = false;
  let saveTimer: ReturnType<typeof setInterval> | undefined;
  let droppedTimer: ReturnType<typeof setTimeout> | undefined;
  let renewTimer: ReturnType<typeof setTimeout> | undefined;

  function applyPlay(dto: PlayDto) {
    const subtitle = shownSubtitle(dto.subtitles);
    playback.value = {
      fileUrl: links.streamUrl(dto.fileUrl),
      ...(subtitle ? { subtitle: { ...subtitle, url: links.streamUrl(subtitle.url) } } : {}),
      durationSeconds: dto.durationSeconds,
    };
    playedSinceLink = false;
    renewLinkAt = Date.now() + dto.linksExpireInMs - RENEW_BEFORE_EXPIRY_MS;
  }

  async function requestLink(): Promise<boolean> {
    const result = await links.play().catch(() => failedPlay);
    if (!result) return false;
    if ('error' in result) {
      screen.value = result.error === 'streamNotSetUp' ? 'notSetUp' : 'cantPlay';
      return false;
    }
    applyPlay(result.play);
    return true;
  }

  async function save(seconds = video?.currentTime ?? currentTime.value): Promise<WatchResult | undefined> {
    if (!started) return undefined;
    return links.savePosition(Math.max(0, seconds)).catch(() => undefined);
  }

  function stopSaving() {
    clearInterval(saveTimer);
    saveTimer = undefined;
  }

  function stopStallTimers() {
    clearTimeout(droppedTimer);
    droppedTimer = undefined;
    clearTimeout(renewTimer);
    renewTimer = undefined;
  }

  function stopTimers() {
    stopSaving();
    stopStallTimers();
  }

  async function renewLink(at: number) {
    stopTimers();
    pendingSeek = at;
    buffering.value = true;
    if (await requestLink()) screen.value = 'playing';
  }

  function showSubtitles(element: PlayerVideo) {
    const track = element.textTracks[0];
    if (!track) return;
    track.mode = subtitlesOn.value ? 'hidden' : 'disabled';
    track.oncuechange = () => (subtitleLine.value = subtitlesOn.value ? cueText(track.activeCues) : '');
    if (!subtitlesOn.value) subtitleLine.value = '';
  }

  function attach(element: PlayerVideo): () => void {
    video = element;
    const removers = [
      listen(element, 'loadedmetadata', () => {
        if (Number.isFinite(element.duration)) mediaDuration.value = element.duration;
        if (pendingSeek > 0) element.currentTime = pendingSeek;
        showSubtitles(element);
        element.play().catch(() => (paused.value = true));
      }),
      listen(element, 'playing', () => {
        started = true;
        playedSinceLink = true;
        paused.value = false;
        buffering.value = false;
        stopStallTimers();
        screen.value = 'playing';
        saveTimer ??= setInterval(() => void save(), SAVE_EVERY_MS);
      }),
      listen(element, 'pause', () => {
        paused.value = true;
        buffering.value = false;
        stopTimers();
        void save();
      }),
      listen(element, 'waiting', () => {
        buffering.value = true;
        stopStallTimers();
        const at = element.currentTime;
        const untilRenew = renewLinkAt - Date.now();
        if (playedSinceLink && untilRenew < DROPPED_AFTER_MS) renewTimer = setTimeout(() => void renewLink(at), Math.max(0, untilRenew));
        droppedTimer = setTimeout(() => {
          screen.value = 'dropped';
          element.pause();
        }, DROPPED_AFTER_MS);
      }),
      listen(element, 'timeupdate', () => (currentTime.value = element.currentTime)),
      listen(element, 'seeked', () => void save()),
      listen(element, 'ended', async () => {
        stopTimers();
        const result = await save(duration.value);
        endedWatched.value = Boolean(result && 'watched' in result && result.watched);
        screen.value = 'ended';
      }),
      listen(element, 'error', () => {
        const at = element.currentTime || currentTime.value;
        if (playedSinceLink) void renewLink(at);
        else {
          stopTimers();
          screen.value = 'cantPlay';
        }
      }),
    ];
    return () => {
      for (const remove of removers) remove();
      if (video === element) video = undefined;
    };
  }

  return {
    screen,
    playback,
    paused,
    buffering,
    currentTime,
    duration,
    subtitlesOn,
    subtitleLine,
    endedWatched,
    attach,
    save,
    start: requestLink,
    stop() {
      stopTimers();
      void save();
    },
    togglePlay() {
      if (!video) return;
      if (video.paused) video.play().catch(() => (paused.value = true));
      else video.pause();
    },
    seekTo(seconds: number) {
      if (!video) return;
      video.currentTime = Math.min(Math.max(0, seconds), duration.value || seconds);
      currentTime.value = video.currentTime;
    },
    toggleSubtitles() {
      subtitlesOn.value = !subtitlesOn.value;
      if (video) showSubtitles(video);
    },
    retry: () => renewLink(currentTime.value),
  };
}

export type PlayerSession = ReturnType<typeof playerSession>;
