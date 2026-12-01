import type { PlayAudio, PlayDto, PlayResult, PlaySource, PlaySourceFormat, PlaySubtitle, WatchResult } from '@omnarr/contracts';
import { computed, ref, shallowRef } from 'vue';

import { DROPPED_AFTER_MS, RENEW_BEFORE_EXPIRY_MS, SAVE_EVERY_MS } from './player';
import { autoQuality, bufferedEndAt, READ_EVERY_MS, type SettledHeight } from './playerAuto';
import { type Height, playableHeights, type QualityChoice, qualityLabel } from './playerHeights';
import { BUSY_TRIES, BUSY_WAIT_MS } from './playerRemux';
import { fileDuration, NOTHING_STREAMED, plainTrack, type PlayerStream, type StreamLinks, streamFor } from './playerStream';
import { type HeldLanguages, heldLanguage, startingPicks, type TrackPicks } from './playerTracks';

export type PlayerScreen = 'loading' | 'playing' | 'dropped' | 'cantPlay' | 'notSetUp' | 'preparing' | 'ended';
export type PlayerOverlay = Extract<PlayerScreen, 'dropped' | 'cantPlay' | 'notSetUp' | 'preparing' | 'ended'>;

const OVERLAYS: ReadonlySet<PlayerScreen> = new Set<PlayerOverlay>(['dropped', 'cantPlay', 'notSetUp', 'preparing', 'ended']);
export const isOverlay = (screen: PlayerScreen): screen is PlayerOverlay => OVERLAYS.has(screen);

export type Playback = { url: string; subtitle?: PlaySubtitle; durationSeconds: number | null };

export type PlayerTracks = { audio: PlayAudio[]; subtitles: PlaySubtitle[] };

export type PlayOn = { choice: QualityChoice; held: HeldLanguages; picture?: Playback };

type Streaming = { phase: 'opening'; stream: PlayerStream; at: number } | { phase: 'open'; stream: PlayerStream };

type MediaEvent = keyof HTMLMediaElementEventMap;

export interface PlayerVideo {
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly seeking: boolean;
  readonly buffered: TimeRanges;
  readonly textTracks: ArrayLike<TextTrack>;
  readonly audioTracks?: ArrayLike<{ enabled: boolean }>;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  addEventListener<K extends MediaEvent>(type: K, listener: (event: HTMLMediaElementEventMap[K]) => void): void;
  removeEventListener<K extends MediaEvent>(type: K, listener: (event: HTMLMediaElementEventMap[K]) => void): void;
}

export type PlayerLinks = StreamLinks & {
  play: () => Promise<PlayResult | undefined>;
  savePosition: (seconds: number) => Promise<WatchResult | undefined>;
  decodes: (format: PlaySourceFormat | null) => boolean;
  settledHeight: SettledHeight;
};

function listen<K extends MediaEvent>(video: PlayerVideo, type: K, listener: (event: HTMLMediaElementEventMap[K]) => void): () => void {
  video.addEventListener(type, listener);
  return () => video.removeEventListener(type, listener);
}

const cueText = (cues: ArrayLike<TextTrackCue>, at: number): string =>
  Array.from(cues)
    .flatMap((cue) => (cue instanceof VTTCue && cue.startTime <= at && at < cue.endTime ? [cue.getCueAsHTML().textContent ?? ''] : []))
    .join('\n');

function hear(element: PlayerVideo, stream: PlayerStream) {
  if (stream.hears === null) return;
  const heard = element.audioTracks ?? [];
  for (let index = 0; index < heard.length; index++) heard[index]!.enabled = index === stream.hears;
}

const failedPlay: PlayResult = { error: 'notPlayable' };
const NO_PICKS: TrackPicks = { audio: null, subtitle: null };
const NO_TRACKS: PlayerTracks = { audio: [], subtitles: [] };
export const FIRST_PLAY: PlayOn = { choice: 'auto', held: {} };

export function playerSession(startAt: number, links: PlayerLinks, playOn: PlayOn = FIRST_PLAY) {
  const screen = ref<PlayerScreen>('loading');
  const playback = shallowRef<Playback | undefined>(playOn.picture);
  const paused = ref(true);
  const buffering = ref(false);
  const currentTime = ref(startAt);
  const mediaDuration = ref<number>();
  const subtitleLine = ref('');
  const endedWatched = ref(false);
  const heights = shallowRef<Height[]>([]);
  const choice = ref<QualityChoice>(playOn.choice);
  const playing = shallowRef<PlaySource>();
  const tracks = shallowRef<PlayerTracks>(NO_TRACKS);
  const picks = ref<TrackPicks>(NO_PICKS);
  const primaryFileId = ref<string>();
  const playingHeight = computed(() => heights.value.find((height) => height.source.url === playing.value?.url));
  const duration = computed(() => playback.value?.durationSeconds ?? mediaDuration.value ?? 0);
  const quality = computed(() => qualityLabel(choice.value, playingHeight.value));
  const onPrimary = computed(() => playing.value !== undefined && playing.value.fileId === primaryFileId.value);
  const audioChoices = computed(() => (onPrimary.value && tracks.value.audio.length > 1 ? tracks.value.audio : []));

  const auto = autoQuality(links.settledHeight);
  const failedSources = new Set<string>();
  const held: HeldLanguages = { ...playOn.held };
  let video: PlayerVideo | undefined;
  let dto: PlayDto | undefined;
  let resumeAt = startAt;
  let streaming: Streaming = { phase: 'opening', stream: NOTHING_STREAMED, at: startAt };
  let routing: AbortController | undefined;
  let remuxReopens = 0;
  let sourcePlayed = false;
  let renewLinkAt = Infinity;
  let started = false;
  let saveTimer: ReturnType<typeof setInterval> | undefined;
  let readTimer: ReturnType<typeof setInterval> | undefined;
  let droppedTimer: ReturnType<typeof setTimeout> | undefined;
  let renewTimer: ReturnType<typeof setTimeout> | undefined;

  const mediaTime = (element: PlayerVideo) => streaming.stream.startsAt + element.currentTime;
  const position = () => (streaming.phase === 'opening' ? streaming.at : video ? mediaTime(video) : currentTime.value);

  const offeredHeights = (play: PlayDto): Height[] =>
    playableHeights(
      play.sources.filter((source) => !failedSources.has(source.fileId)),
      links.decodes,
    );

  function untriedPrimary(play: PlayDto): PlaySource | undefined {
    const primary = play.sources[0];
    return !play.rungDue && primary && !failedSources.has(primary.fileId) ? primary : undefined;
  }

  const bufferPosition = (element: PlayerVideo) => ({
    bufferedEnd: streaming.stream.startsAt + bufferedEndAt(element.buffered, element.currentTime),
    currentTime: mediaTime(element),
  });

  function pick(play: PlayDto, offered: Height[]): PlaySource | undefined {
    const kept = offered.find((height) => height.height === choice.value);
    if (kept) return kept.source;
    choice.value = 'auto';
    if (offered.length === 0) return untriedPrimary(play);
    return auto.pick(offered)?.source;
  }

  const pickedSubtitle = (): PlaySubtitle | undefined => (picks.value.subtitle === null ? undefined : tracks.value.subtitles[picks.value.subtitle]);

  function playbackOf(url: string): Playback {
    const subtitle = pickedSubtitle();
    return {
      url,
      ...(subtitle ? { subtitle: { ...subtitle, url: links.streamUrl(subtitle.url) } } : {}),
      durationSeconds: dto?.durationSeconds ?? null,
    };
  }

  const audioLanguage = (index: number | null) => (index === null ? undefined : tracks.value.audio[index]?.language);

  function settleAudio(requested: number | null, routed: number | null) {
    picks.value = { ...picks.value, audio: routed };
    if (routed !== requested && held.audio !== undefined) held.audio = heldLanguage(audioLanguage(routed));
  }

  async function route(source: PlaySource, at: number): Promise<PlayerStream | undefined> {
    routing?.abort();
    const load = new AbortController();
    routing = load;
    streaming = { phase: 'opening', stream: streaming.stream, at };
    currentTime.value = at;
    const requested = picks.value.audio;
    const request = { source, onPrimary: source.fileId === primaryFileId.value, audio: tracks.value.audio, picked: requested, at };
    const routed = await streamFor(request, links, load.signal);
    if (load.signal.aborted) return undefined;
    routing = undefined;
    settleAudio(requested, routed.picked);
    return routed.stream;
  }

  function take(next: PlayerStream, at: number): 'reloads' | 'inPlace' {
    if (next.url === streaming.stream.url) {
      streaming = { phase: 'open', stream: next };
      if (video) hear(video, next);
      return 'inPlace';
    }
    streaming = { phase: 'opening', stream: next, at };
    sourcePlayed = false;
    auto.loaded(next.startsAt + next.opensAt);
    playback.value = playbackOf(next.url);
    return 'reloads';
  }

  function endOpening() {
    if (streaming.phase === 'opening') streaming = { phase: 'open', stream: streaming.stream };
  }

  function resumeOpeningAt(at: number) {
    const { stream } = streaming;
    streaming = { phase: 'opening', stream: { ...stream, opensAt: at - stream.startsAt }, at };
  }

  async function loadSource(source: PlaySource, at: number) {
    playing.value = source;
    const next = await route(source, at);
    if (next) take(next, at);
  }

  async function leaveRemux(at: number) {
    settleAudio(picks.value.audio, plainTrack(tracks.value.audio));
    if (playing.value) await loadSource(playing.value, at);
  }

  async function reopenRemux(at: number) {
    if (remuxReopens >= BUSY_TRIES) {
      remuxReopens = 0;
      await leaveRemux(at);
      return;
    }
    remuxReopens++;
    const busy = streaming.stream;
    await new Promise((waited) => setTimeout(waited, BUSY_WAIT_MS));
    if (streaming.stream === busy) video?.load();
  }

  function showNothingPlays() {
    stopTimers();
    screen.value = dto?.rungDue ? 'preparing' : 'cantPlay';
  }

  async function playFrom(at: number, reload: boolean): Promise<boolean> {
    if (!dto) return false;
    heights.value = offeredHeights(dto);
    const source = pick(dto, heights.value);
    if (!source) {
      showNothingPlays();
      return false;
    }
    if (reload || source.fileId !== playing.value?.fileId) await loadSource(source, at);
    return true;
  }

  function applyPlay(play: PlayDto): Promise<boolean> {
    const firstLink = dto === undefined;
    dto = play;
    primaryFileId.value = play.sources[0]?.fileId;
    tracks.value = { audio: play.audio, subtitles: play.subtitles };
    if (firstLink) picks.value = startingPicks(play, held);
    renewLinkAt = Date.now() + play.linksExpireInMs - RENEW_BEFORE_EXPIRY_MS;
    return playFrom(resumeAt, true);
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

  async function switchTo(height: Height | undefined) {
    if (!height || height.source.url === playing.value?.url) return;
    stopStallTimers();
    buffering.value = true;
    await loadSource(height.source, position());
  }

  function read() {
    if (!video) return;
    void switchTo(auto.onReading(heights.value, playingHeight.value, bufferPosition(video)));
  }

  function noteStall() {
    if (sourcePlayed && !video?.seeking) void switchTo(auto.onStall(heights.value));
  }

  async function save(seconds = position()): Promise<WatchResult | undefined> {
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
    resumeAt = at;
    buffering.value = true;
    if (await requestLink()) screen.value = 'playing';
  }

  async function giveUpOnSource(at: number) {
    if (playing.value) failedSources.add(playing.value.fileId);
    stopTimers();
    resumeAt = at;
    buffering.value = true;
    if (!(await playFrom(at, false))) buffering.value = false;
  }

  function showSubtitleLine(element: PlayerVideo) {
    const track = element.textTracks[0];
    if (!track || !playback.value?.subtitle) {
      subtitleLine.value = '';
      return;
    }
    if (track.mode !== 'hidden') {
      track.mode = 'hidden';
      track.oncuechange = () => showSubtitleLine(element);
    }
    subtitleLine.value = cueText(track.cues ?? [], mediaTime(element));
  }

  function attach(element: PlayerVideo): () => void {
    video = element;
    const removers = [
      listen(element, 'loadedmetadata', () => {
        const { stream } = streaming;
        mediaDuration.value = fileDuration(stream, element.duration) ?? mediaDuration.value;
        element.currentTime = stream.opensAt;
        hear(element, stream);
        showSubtitleLine(element);
        element.play().catch(() => (paused.value = true));
      }),
      listen(element, 'playing', () => {
        started = true;
        endOpening();
        remuxReopens = 0;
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
        const at = position();
        const untilRenew = renewLinkAt - Date.now();
        if (sourcePlayed && untilRenew < DROPPED_AFTER_MS) renewTimer = setTimeout(() => void renewLink(at), Math.max(0, untilRenew));
        droppedTimer = setTimeout(() => {
          screen.value = 'dropped';
          element.pause();
        }, DROPPED_AFTER_MS);
        noteStall();
      }),
      listen(element, 'timeupdate', () => {
        if (streaming.phase === 'opening') return;
        currentTime.value = mediaTime(element);
        showSubtitleLine(element);
      }),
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
        else if (streaming.stream.seek === 'reload') void reopenRemux(at);
        else void giveUpOnSource(at);
      }),
    ];
    return () => {
      for (const remove of removers) remove();
      if (video === element) video = undefined;
    };
  }

  async function seekTo(seconds: number) {
    if (!video) return;
    const at = Math.min(Math.max(0, seconds), duration.value || seconds);
    currentTime.value = at;
    if (streaming.stream.seek === 'inPlace') {
      if (streaming.phase === 'opening') resumeOpeningAt(at);
      video.currentTime = at;
    } else if (playing.value) {
      buffering.value = true;
      await loadSource(playing.value, at);
    }
  }

  async function pickAudio(index: number) {
    const track = tracks.value.audio[index];
    if (index === picks.value.audio || !track) return;
    picks.value = { ...picks.value, audio: index };
    held.audio = heldLanguage(track.language);
    if (!playing.value) return;
    const at = position();
    const next = await route(playing.value, at);
    if (!next || take(next, at) === 'inPlace') return;
    stopStallTimers();
    buffering.value = true;
  }

  function pickSubtitle(index: number | null) {
    const track = index === null ? undefined : tracks.value.subtitles[index];
    if (index === picks.value.subtitle || (index !== null && !track)) return;
    picks.value = { ...picks.value, subtitle: index };
    held.subtitle = track ? heldLanguage(track.language) : 'off';
    if (playback.value) playback.value = playbackOf(playback.value.url);
    subtitleLine.value = '';
  }

  return {
    screen,
    playback,
    paused,
    buffering,
    currentTime,
    duration,
    subtitleLine,
    endedWatched,
    heights,
    choice,
    quality,
    tracks,
    picks,
    audioChoices,
    attach,
    save,
    start: requestLink,
    playOn: (): PlayOn => ({ choice: choice.value, held: { ...held }, picture: playback.value }),
    stop() {
      stopTimers();
      routing?.abort();
      void save();
    },
    togglePlay() {
      if (!video) return;
      if (video.paused) video.play().catch(() => (paused.value = true));
      else video.pause();
    },
    seekTo,
    pickAudio,
    pickSubtitle,
    async choose(next: QualityChoice) {
      choice.value = next;
      if (next === 'auto') {
        if (playingHeight.value) auto.follow(playingHeight.value);
        return;
      }
      auto.release();
      await switchTo(heights.value.find((offered) => offered.height === next));
    },
    retry: () => renewLink(currentTime.value),
  };
}

export type PlayerSession = ReturnType<typeof playerSession>;
