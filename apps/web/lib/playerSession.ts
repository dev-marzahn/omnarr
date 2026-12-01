import type { PlayDto, PlayResult, PlaySource, PlaySourceFormat, PlaySubtitle, WatchResult } from '@omnarr/contracts';
import { computed, ref, shallowRef } from 'vue';

import { DROPPED_AFTER_MS, RENEW_BEFORE_EXPIRY_MS, SAVE_EVERY_MS, shownSubtitle } from './player';
import { autoQuality, bufferedEndAt, READ_EVERY_MS, type SettledHeight } from './playerAuto';
import { type Height, playableHeights, type QualityChoice, qualityLabel } from './playerHeights';

export type PlayerScreen = 'loading' | 'playing' | 'dropped' | 'cantPlay' | 'notSetUp' | 'preparing' | 'ended';
export type PlayerOverlay = Extract<PlayerScreen, 'dropped' | 'cantPlay' | 'notSetUp' | 'preparing' | 'ended'>;

const OVERLAYS: ReadonlySet<PlayerScreen> = new Set<PlayerOverlay>(['dropped', 'cantPlay', 'notSetUp', 'preparing', 'ended']);
export const isOverlay = (screen: PlayerScreen): screen is PlayerOverlay => OVERLAYS.has(screen);

export type Playback = { url: string; subtitle?: PlaySubtitle; durationSeconds: number | null };

type MediaEvent = keyof HTMLMediaElementEventMap;

export interface PlayerVideo {
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly seeking: boolean;
  readonly buffered: TimeRanges;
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
  decodes: (format: PlaySourceFormat | null) => boolean;
  settledHeight: SettledHeight;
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
  const heights = shallowRef<Height[]>([]);
  const choice = ref<QualityChoice>('auto');
  const playing = shallowRef<PlaySource>();
  const playingHeight = computed(() => heights.value.find((height) => height.source.url === playing.value?.url));
  const duration = computed(() => playback.value?.durationSeconds ?? mediaDuration.value ?? 0);
  const quality = computed(() => qualityLabel(choice.value, playingHeight.value));

  const auto = autoQuality(links.settledHeight);
  const failedSources = new Set<string>();
  let video: PlayerVideo | undefined;
  let dto: PlayDto | undefined;
  let subtitle: PlaySubtitle | undefined;
  let pendingSeek = startAt;
  let sourcePlayed = false;
  let renewLinkAt = Infinity;
  let started = false;
  let saveTimer: ReturnType<typeof setInterval> | undefined;
  let readTimer: ReturnType<typeof setInterval> | undefined;
  let droppedTimer: ReturnType<typeof setTimeout> | undefined;
  let renewTimer: ReturnType<typeof setTimeout> | undefined;

  const position = () => video?.currentTime || currentTime.value;

  const offeredHeights = (play: PlayDto): Height[] =>
    playableHeights(
      play.sources.filter((source) => !failedSources.has(source.fileId)),
      links.decodes,
    );

  function untriedPrimary(play: PlayDto): PlaySource | undefined {
    const primary = play.sources[0];
    return !play.rungDue && primary && !failedSources.has(primary.fileId) ? primary : undefined;
  }

  const bufferPosition = (element: PlayerVideo) => ({ bufferedEnd: bufferedEndAt(element.buffered, element.currentTime), currentTime: element.currentTime });

  function pick(play: PlayDto, offered: Height[]): PlaySource | undefined {
    const held = offered.find((height) => height.height === choice.value);
    if (held) return held.source;
    choice.value = 'auto';
    if (offered.length === 0) return untriedPrimary(play);
    return auto.pick(offered)?.source;
  }

  function load(source: PlaySource, at: number) {
    if (!dto) return;
    playing.value = source;
    playback.value = {
      url: links.streamUrl(source.url),
      ...(subtitle ? { subtitle } : {}),
      durationSeconds: dto.durationSeconds,
    };
    pendingSeek = at;
    sourcePlayed = false;
    auto.loaded(at);
  }

  function showNothingPlays() {
    stopTimers();
    screen.value = dto?.rungDue ? 'preparing' : 'cantPlay';
  }

  function playFrom(at: number): boolean {
    if (!dto) return false;
    heights.value = offeredHeights(dto);
    const source = pick(dto, heights.value);
    if (!source) {
      showNothingPlays();
      return false;
    }
    if (source.url !== playing.value?.url) load(source, at);
    return true;
  }

  function applyPlay(play: PlayDto): boolean {
    dto = play;
    const shownTrack = shownSubtitle(play.subtitles);
    subtitle = shownTrack && { ...shownTrack, url: links.streamUrl(shownTrack.url) };
    const shown = playFrom(pendingSeek);
    renewLinkAt = Date.now() + play.linksExpireInMs - RENEW_BEFORE_EXPIRY_MS;
    return shown;
  }

  async function requestLink(): Promise<boolean> {
    const result = await links.play().catch(() => failedPlay);
    if (!result) return false;
    if ('error' in result) {
      screen.value = result.error === 'streamNotSetUp' ? 'notSetUp' : 'cantPlay';
      return false;
    }
    return applyPlay(result.play);
  }

  function switchTo(height: Height | undefined) {
    if (!height || height.source.url === playing.value?.url) return;
    stopStallTimers();
    buffering.value = true;
    load(height.source, position());
  }

  function read() {
    if (!video) return;
    switchTo(auto.onReading(heights.value, playingHeight.value, bufferPosition(video)));
  }

  function noteStall() {
    if (sourcePlayed && !video?.seeking) switchTo(auto.onStall(heights.value));
  }

  async function save(seconds = video?.currentTime ?? currentTime.value): Promise<WatchResult | undefined> {
    if (!started) return undefined;
    return links.savePosition(Math.max(0, seconds)).catch(() => undefined);
  }

  function stopSaving() {
    clearInterval(saveTimer);
    saveTimer = undefined;
    clearInterval(readTimer);
    readTimer = undefined;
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

  function giveUpOnSource(at: number) {
    if (playing.value) failedSources.add(playing.value.fileId);
    stopTimers();
    pendingSeek = at;
    if (playFrom(at)) buffering.value = true;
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
        if (!sourcePlayed) auto.firstFrame(bufferPosition(element));
        sourcePlayed = true;
        paused.value = false;
        buffering.value = false;
        stopStallTimers();
        screen.value = 'playing';
        saveTimer ??= setInterval(() => void save(), SAVE_EVERY_MS);
        readTimer ??= setInterval(read, READ_EVERY_MS);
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
        if (sourcePlayed && untilRenew < DROPPED_AFTER_MS) renewTimer = setTimeout(() => void renewLink(at), Math.max(0, untilRenew));
        droppedTimer = setTimeout(() => {
          screen.value = 'dropped';
          element.pause();
        }, DROPPED_AFTER_MS);
        noteStall();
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
        const at = position();
        if (sourcePlayed) void renewLink(at);
        else giveUpOnSource(at);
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
    heights,
    choice,
    quality,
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
    choose(next: QualityChoice) {
      choice.value = next;
      if (next === 'auto') {
        if (playingHeight.value) auto.follow(playingHeight.value);
        return;
      }
      auto.release();
      switchTo(heights.value.find((offered) => offered.height === next));
    },
    retry: () => renewLink(currentTime.value),
  };
}

export type PlayerSession = ReturnType<typeof playerSession>;
