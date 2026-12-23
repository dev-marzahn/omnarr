import {
  heightLabel,
  type Markers,
  type PlayDto,
  type PlayRefusal,
  type PlaySource,
  type PlaySourceFormat,
  type PlaySubtitle,
  type WatchResult,
} from '@omnarr/contracts';
import { computed, ref, shallowRef } from 'vue';

import { DROPPED_AFTER_MS, RENEW_BEFORE_EXPIRY_MS, SAVE_EVERY_MS } from './player';
import { autoQuality, bufferedEndAt, READ_EVERY_MS, type SettledHeight } from './playerAuto';
import { type Height, playableHeights, type QualityChoice, qualityLabel } from './playerHeights';
import { BUSY_TRIES, BUSY_WAIT_MS } from './playerRemux';
import { fileDuration, NOTHING_STREAMED, plainTrack, type PlayerAudio, type PlayerStream, type StreamLinks, streamFor } from './playerStream';
import { type HeldLanguages, heldLanguage, startingPicks, type TrackPicks } from './playerTracks';

export type PlayerScreen = 'loading' | 'playing' | 'dropped' | 'cantPlay' | 'notSetUp' | 'preparing' | 'ended';
export type PlayerOverlay = Extract<PlayerScreen, 'dropped' | 'cantPlay' | 'notSetUp' | 'preparing' | 'ended'>;

const OVERLAYS: ReadonlySet<PlayerScreen> = new Set<PlayerOverlay>(['dropped', 'cantPlay', 'notSetUp', 'preparing', 'ended']);
export const isOverlay = (screen: PlayerScreen): screen is PlayerOverlay => OVERLAYS.has(screen);

export type Playback = { url: string; subtitle?: PlaySubtitle; durationSeconds: number | null };

export type PlayerTracks = { audio: PlayerAudio[]; subtitles: PlaySubtitle[] };

export type PlayerPlay = Omit<PlayDto, 'audio' | 'resumeSeconds' | 'watched'> & { audio: PlayerAudio[]; onPhone?: true };
export type PlayerPlayResult = { play: PlayerPlay } | { error: PlayRefusal };

export type PlayOn = { choice: QualityChoice; held: HeldLanguages; picture?: Playback };

type Streaming = { phase: 'opening'; stream: PlayerStream; at: number; switchingHeight: boolean } | { phase: 'open'; stream: PlayerStream };

export type HeightSwitch = { to: string | undefined };
export type SwitchScreen = { shows: 'loading' } | { shows: 'heldFrame'; line: string };

const HAVE_CURRENT_DATA = 2;
export const frameToHold = (readyState: number) => readyState >= HAVE_CURRENT_DATA;

export function switchScreen(heightSwitch: HeightSwitch, frameHeld: boolean): SwitchScreen {
  if (!frameHeld) return { shows: 'loading' };
  return { shows: 'heldFrame', line: heightSwitch.to ? `Switching to ${heightSwitch.to}…` : 'Switching…' };
}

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

export type SavePosition = (seconds: number) => Promise<WatchResult | undefined>;

export type PlayerLinks = StreamLinks & {
  play: (failedFileIds: ReadonlySet<string>) => Promise<PlayerPlayResult | undefined>;
  savePosition: SavePosition;
  savePositionAsPageCloses: SavePosition;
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

const failedPlay: PlayerPlayResult = { error: 'notPlayable' };
const NO_PICKS: TrackPicks = { audio: null, subtitle: null };
const NO_TRACKS: PlayerTracks = { audio: [], subtitles: [] };
export const FIRST_PLAY: PlayOn = { choice: 'auto', held: {} };

export function playerSession(startAt: number, links: PlayerLinks, playOn: PlayOn = FIRST_PLAY) {
  const finished = ref(false);
  const unfinishedScreen = ref<Exclude<PlayerScreen, 'ended'>>('loading');
  const screen = computed<PlayerScreen>(() => (finished.value ? 'ended' : unfinishedScreen.value));
  const playback = shallowRef<Playback | undefined>(playOn.picture);
  const paused = ref(true);
  const buffering = ref(false);
  const seekPending = ref(false);
  const seekLanding = computed(() => screen.value === 'playing' && (seekPending.value || buffering.value));
  const currentTime = ref(startAt);
  const mediaDuration = ref<number>();
  const subtitleLine = ref('');
  const endedWatched = ref(false);
  const heights = shallowRef<Height[]>([]);
  const wanted = ref<QualityChoice>(playOn.choice);
  const choice = computed<QualityChoice>(() => (heights.value.some(({ height }) => height === wanted.value) ? wanted.value : 'auto'));
  const playing = shallowRef<PlaySource>();
  const tracks = shallowRef<PlayerTracks>(NO_TRACKS);
  const markers = shallowRef<Markers>({});
  const picks = ref<TrackPicks>(NO_PICKS);
  const primaryFileId = ref<string>();
  const streaming = shallowRef<Streaming>({ phase: 'opening', stream: NOTHING_STREAMED, at: startAt, switchingHeight: false });
  const playingHeight = computed(() => heights.value.find((height) => height.source.url === playing.value?.url));
  const heightSwitch = computed<HeightSwitch | undefined>((shown) => {
    if (!switchingHeight() || screen.value !== 'playing') return undefined;
    const to = playing.value?.format ? heightLabel(playing.value.format.heightClass) : undefined;
    return shown?.to === to ? shown : { to };
  });
  const reachedTime = computed(() =>
    streaming.value.phase === 'opening' ? currentTime.value : Math.max(currentTime.value, streaming.value.stream.leadInEndsAt),
  );
  const duration = computed(() => playback.value?.durationSeconds ?? mediaDuration.value ?? 0);
  const quality = computed(() => qualityLabel(choice.value, playingHeight.value));
  const onPrimary = computed(() => playing.value !== undefined && playing.value.fileId === primaryFileId.value);
  const audioChoices = computed(() => (onPrimary.value && tracks.value.audio.length > 1 ? tracks.value.audio : []));

  let auto = autoQuality(links.settledHeight);
  const failedSources = new Set<string>();
  const held: HeldLanguages = { ...playOn.held };
  let video: PlayerVideo | undefined;
  let detach: (() => void) | undefined;
  let dto: PlayerPlay | undefined;
  let resumeAt = startAt;
  let routing: AbortController | undefined;
  let remuxReopens = 0;
  let sourcePlayed = false;
  let playsOnOpen = true;
  let renewLinkAt = Infinity;
  let started = false;
  let saveTimer: ReturnType<typeof setInterval> | undefined;
  let readTimer: ReturnType<typeof setInterval> | undefined;
  let droppedTimer: ReturnType<typeof setTimeout> | undefined;
  let renewTimer: ReturnType<typeof setTimeout> | undefined;

  function switchingHeight(): boolean {
    const now = streaming.value;
    return now.phase === 'opening' && now.switchingHeight;
  }

  const mediaTime = (element: PlayerVideo) => streaming.value.stream.startsAt + element.currentTime;

  function position(): number {
    if (finished.value) return Math.max(duration.value, currentTime.value);
    const now = streaming.value;
    if (now.phase === 'opening') return now.at;
    return video ? mediaTime(video) : currentTime.value;
  }

  const offeredHeights = (play: PlayerPlay): Height[] =>
    playableHeights(
      play.sources.filter((source) => !failedSources.has(source.fileId)),
      links.decodes,
    );

  function untriedPrimary(play: PlayerPlay): PlaySource | undefined {
    const primary = play.sources[0];
    return !play.rungDue && primary && !failedSources.has(primary.fileId) ? primary : undefined;
  }

  const bufferPosition = (element: PlayerVideo) => ({
    bufferedEnd: streaming.value.stream.startsAt + bufferedEndAt(element.buffered, element.currentTime),
    currentTime: mediaTime(element),
  });

  function pick(play: PlayerPlay, offered: Height[]): PlaySource | undefined {
    const kept = offered.find((height) => height.height === wanted.value);
    if (kept) return kept.source;
    if (!play.onPhone) wanted.value = 'auto';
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

  async function route(source: PlaySource, at: number, switches: boolean): Promise<PlayerStream | undefined> {
    routing?.abort();
    const load = new AbortController();
    routing = load;
    streaming.value = { phase: 'opening', stream: streaming.value.stream, at, switchingHeight: switches };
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
    const switches = switchingHeight();
    const sameUrl = next.url === streaming.value.stream.url;
    if (sameUrl && next.seek === 'inPlace') {
      streaming.value = switches ? { phase: 'opening', stream: next, at, switchingHeight: true } : { phase: 'open', stream: next };
      if (video) hear(video, next);
      return 'inPlace';
    }
    streaming.value = { phase: 'opening', stream: next, at, switchingHeight: switches };
    sourcePlayed = false;
    auto.loaded(next.startsAt + next.opensAt);
    if (sameUrl) video?.load();
    else playback.value = playbackOf(next.url);
    return 'reloads';
  }

  const openingHere = () => !routing && streaming.value.phase === 'opening';
  const replacingRemux = () => routing !== undefined && streaming.value.stream.seek === 'reload';

  function frameShown() {
    stopStallTimers();
    if (replacingRemux()) return;
    if (openingHere()) streaming.value = { phase: 'open', stream: streaming.value.stream };
    buffering.value = false;
  }

  function resumeOpeningAt(at: number) {
    const now = streaming.value;
    if (now.phase !== 'opening') return;
    streaming.value = { ...now, stream: { ...now.stream, opensAt: at - now.stream.startsAt }, at };
  }

  async function loadSource(source: PlaySource, at: number, switches: boolean) {
    playing.value = source;
    const next = await route(source, at, switches);
    if (next) take(next, at);
  }

  async function leaveRemux(at: number) {
    settleAudio(picks.value.audio, plainTrack(tracks.value.audio));
    if (playing.value) await loadSource(playing.value, at, switchingHeight());
  }

  async function reopenRemux(at: number) {
    if (remuxReopens >= BUSY_TRIES) {
      remuxReopens = 0;
      await leaveRemux(at);
      return;
    }
    remuxReopens++;
    const busy = streaming.value.stream;
    await new Promise((waited) => setTimeout(waited, BUSY_WAIT_MS));
    if (streaming.value.stream === busy) video?.load();
  }

  function showNothingPlays() {
    stopTimers();
    unfinishedScreen.value = dto?.rungDue ? 'preparing' : 'cantPlay';
  }

  async function playFrom(at: number, reload: boolean): Promise<boolean> {
    if (!dto) return false;
    heights.value = offeredHeights(dto);
    const source = pick(dto, heights.value);
    if (!source) {
      showNothingPlays();
      return false;
    }
    if (reload || source.fileId !== playing.value?.fileId) await loadSource(source, at, switchingHeight());
    return true;
  }

  function applyPlay(play: PlayerPlay): Promise<boolean> {
    const fromElsewhere = dto === undefined || dto.onPhone !== play.onPhone;
    dto = play;
    const primary = play.sources[0]?.fileId;
    if (fromElsewhere) markers.value = play.markers;
    else if (primary !== primaryFileId.value) markers.value = {};
    primaryFileId.value = primary;
    tracks.value = { audio: play.audio, subtitles: play.subtitles };
    if (fromElsewhere) {
      picks.value = startingPicks(play, held);
      auto = autoQuality(links.settledHeight);
    }
    renewLinkAt = Date.now() + play.linksExpireInMs - RENEW_BEFORE_EXPIRY_MS;
    return playFrom(resumeAt, true);
  }

  async function requestLink(): Promise<boolean> {
    const result = await links.play(failedSources).catch(() => failedPlay);
    if (!result) return false;
    if ('error' in result) {
      unfinishedScreen.value = result.error === 'streamNotSetUp' ? 'notSetUp' : 'cantPlay';
      return false;
    }
    return applyPlay(result.play);
  }

  async function switchTo(height: Height | undefined) {
    if (!height || height.source.url === playing.value?.url) return;
    stopStallTimers();
    buffering.value = true;
    await loadSource(height.source, position(), true);
  }

  function read() {
    if (!video) return;
    void switchTo(auto.onReading(heights.value, playingHeight.value, bufferPosition(video)));
  }

  function noteStall() {
    if (sourcePlayed && !video?.seeking) void switchTo(auto.onStall(heights.value));
  }

  async function saveThrough(send: SavePosition): Promise<WatchResult | undefined> {
    if (!started) return undefined;
    return send(Math.max(0, position())).catch(() => undefined);
  }

  const save = () => saveThrough(links.savePosition);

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
    if (await requestLink()) unfinishedScreen.value = 'playing';
  }

  async function giveUpOnSource(at: number) {
    if (playing.value) failedSources.add(playing.value.fileId);
    stopTimers();
    resumeAt = at;
    buffering.value = true;
    const opens = dto?.onPhone ? requestLink() : playFrom(at, false);
    if (!(await opens)) buffering.value = false;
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

  function pausedHere() {
    paused.value = true;
    buffering.value = false;
    stopTimers();
    void save();
  }

  function reachesCredits(from: number, to: number): boolean {
    const startsAt = markers.value.credits?.startSeconds;
    return startsAt !== undefined && from < startsAt && startsAt <= to;
  }

  async function finish() {
    finished.value = true;
    paused.value = true;
    stopTimers();
    routing?.abort();
    video?.pause();
    detach?.();
    const result = await save();
    endedWatched.value = Boolean(result && 'watched' in result && result.watched);
  }

  function attach(element: PlayerVideo): () => void {
    video = element;
    const removers = [
      listen(element, 'loadedmetadata', () => {
        const { stream } = streaming.value;
        mediaDuration.value = fileDuration(stream, element.duration) ?? mediaDuration.value;
        element.currentTime = stream.opensAt;
        hear(element, stream);
        showSubtitleLine(element);
        if (playsOnOpen) element.play().catch(() => (paused.value = true));
      }),
      listen(element, 'playing', () => {
        started = true;
        frameShown();
        remuxReopens = 0;
        if (!sourcePlayed) auto.firstFrame(bufferPosition(element));
        sourcePlayed = true;
        playsOnOpen = true;
        paused.value = false;
        unfinishedScreen.value = 'playing';
        saveTimer ??= setInterval(() => void save(), SAVE_EVERY_MS);
        readTimer ??= setInterval(read, READ_EVERY_MS);
      }),
      listen(element, 'pause', pausedHere),
      listen(element, 'waiting', () => {
        buffering.value = true;
        stopStallTimers();
        const at = position();
        const untilRenew = renewLinkAt - Date.now();
        if (sourcePlayed && untilRenew < DROPPED_AFTER_MS) renewTimer = setTimeout(() => void renewLink(at), Math.max(0, untilRenew));
        droppedTimer = setTimeout(() => {
          unfinishedScreen.value = 'dropped';
          element.pause();
        }, DROPPED_AFTER_MS);
        noteStall();
      }),
      listen(element, 'timeupdate', () => {
        if (streaming.value.phase === 'opening') return;
        const from = currentTime.value;
        currentTime.value = mediaTime(element);
        if (reachesCredits(from, currentTime.value)) void save();
        showSubtitleLine(element);
      }),
      listen(element, 'seeked', () => {
        seekPending.value = element.seeking || replacingRemux();
        if (element.paused && openingHere()) frameShown();
        void save();
      }),
      listen(element, 'ended', () => void finish()),
      listen(element, 'error', () => {
        const at = position();
        if (sourcePlayed) void renewLink(at);
        else if (streaming.value.stream.seek === 'reload') void reopenRemux(at);
        else void giveUpOnSource(at);
      }),
    ];
    const letGo = () => {
      for (const remove of removers) remove();
      if (video === element) video = undefined;
    };
    detach = letGo;
    return letGo;
  }

  async function seekTo(seconds: number) {
    if (!video) return;
    const at = Math.min(Math.max(0, seconds), duration.value || seconds);
    currentTime.value = at;
    seekPending.value = true;
    if (streaming.value.stream.seek === 'inPlace') {
      resumeOpeningAt(at);
      video.currentTime = at;
    } else if (playing.value) {
      buffering.value = true;
      await loadSource(playing.value, at, switchingHeight());
    }
  }

  async function pickAudio(index: number) {
    const track = tracks.value.audio[index];
    if (index === picks.value.audio || !track) return;
    picks.value = { ...picks.value, audio: index };
    held.audio = heldLanguage(track.language);
    if (!playing.value) return;
    const at = position();
    const next = await route(playing.value, at, switchingHeight());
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
    seekLanding,
    currentTime,
    reachedTime,
    duration,
    subtitleLine,
    endedWatched,
    heights,
    choice,
    quality,
    heightSwitch,
    tracks,
    markers,
    picks,
    audioChoices,
    attach,
    save,
    saveAsPageCloses: () => saveThrough(links.savePositionAsPageCloses),
    start: requestLink,
    playOn: (): PlayOn => ({ choice: wanted.value, held: { ...held }, picture: playback.value }),
    stop() {
      stopTimers();
      routing?.abort();
      void save();
    },
    togglePlay() {
      if (!video) return;
      const resumes = paused.value;
      playsOnOpen = resumes;
      if (resumes) {
        video.play().catch(() => (paused.value = true));
        return;
      }
      const pauseComes = !video.paused;
      video.pause();
      if (!pauseComes) pausedHere();
    },
    seekTo,
    finish,
    pickAudio,
    pickSubtitle,
    async choose(next: QualityChoice) {
      wanted.value = next;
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
