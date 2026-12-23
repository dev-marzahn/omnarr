import { type OfflineAudio, stoppedAt, type UnitWatch, unitWatch, UNKNOWN_TIMELINE, type ViewerPreferences, type WatchTimeline } from '@omnarr/contracts';

import type { OfflinePlayback } from './offline/downloads';
import { patience, SILENT, unlessSilent } from './offline/timing';
import { type PlayerLinks, type PlayerPlay, type PlayerSession, playerSession, type PlayOn } from './playerSession';
import type { PlayerAudio } from './playerStream';

const COPY_FILE_ID = 'copyOnThisPhone';

export type CopyServer = Omit<PlayerLinks, 'savePosition'> & {
  keepPosition: (seconds: number, timeline: WatchTimeline) => Promise<void>;
  hasAllThatWasKept: () => boolean;
  reachable: () => boolean;
  preferences: () => Promise<ViewerPreferences | undefined>;
};

function heardFromFile(track: OfflineAudio, switchesAudioInPlace: boolean): PlayerAudio[] {
  if (track.inPlainFile) return [{ ...track, inPlainFile: true }];
  return switchesAudioInPlace ? [{ ...track, switchedInFile: true }] : [];
}

const playOf = ({ source, audio, subtitles, preferences, durationSeconds, markers }: OfflinePlayback, switchesAudioInPlace: boolean): PlayerPlay => ({
  onPhone: true,
  sources: [{ ...source, fileId: COPY_FILE_ID }],
  rungDue: false,
  audio: audio.flatMap((track) => heardFromFile(track, switchesAudioInPlace)),
  subtitles,
  preferences,
  durationSeconds,
  markers,
  linksExpireInMs: Infinity,
});

type OpenCopy = () => Promise<OfflinePlayback | undefined>;

function copyFirst(server: CopyServer, openCopy: OpenCopy): { links: PlayerLinks; release: () => void } {
  const leaving = new AbortController();
  let playing: OfflinePlayback | undefined;
  let timeline = UNKNOWN_TIMELINE;
  let storageSilent = false;
  let asked: ReturnType<PlayerLinks['play']> | undefined;

  function askServer(failed: ReadonlySet<string>): ReturnType<PlayerLinks['play']> {
    asked ??= server.play(failed).finally(() => (asked = undefined));
    return asked;
  }

  async function openUnlessSlowerThan(streamed: Promise<unknown>): Promise<OfflinePlayback | undefined> {
    const serverAnswered = streamed.then(
      () => undefined,
      () => undefined,
    );
    const opening = openCopy().catch(() => undefined);
    const copy = await unlessSilent(opening, leaving.signal, (signal) => patience(signal).then(() => serverAnswered));
    if (copy !== SILENT) return copy;
    storageSilent = true;
    void opening.then((late) => late?.release());
    return undefined;
  }

  async function withCurrentPreferences(copy: OfflinePlayback): Promise<OfflinePlayback> {
    if (!server.reachable()) return copy;
    const preferences = await unlessSilent(
      server.preferences().catch(() => undefined),
      leaving.signal,
    );
    return preferences === SILENT || !preferences ? copy : { ...copy, preferences };
  }

  function hold(copy: OfflinePlayback | undefined): void {
    playing?.release();
    playing = copy;
  }

  function keepPosition(seconds: number): Promise<UnitWatch> {
    void server.keepPosition(seconds, timeline).catch(() => undefined);
    return Promise.resolve(unitWatch(stoppedAt(seconds, false, timeline), timeline));
  }

  return {
    links: {
      ...server,
      async play(failed) {
        const streamed = askServer(failed);
        const opened = storageSilent || failed.has(COPY_FILE_ID) ? undefined : await openUnlessSlowerThan(streamed);
        hold(opened && (await withCurrentPreferences(opened)));
        if (leaving.signal.aborted) hold(undefined);
        const result = playing ? { play: playOf(playing, server.switchesAudioInPlace) } : await streamed;
        if (result && 'play' in result) timeline = result.play;
        return result;
      },
      savePosition: keepPosition,
      savePositionAsPageCloses(seconds) {
        const kept = keepPosition(seconds);
        return server.hasAllThatWasKept() ? server.savePositionAsPageCloses(seconds) : kept;
      },
      settledHeight: { get: server.settledHeight.get, set: (height) => !playing && server.settledHeight.set(height) },
    },
    release() {
      leaving.abort();
      hold(undefined);
    },
  };
}

export function copySession(startAt: number, server: CopyServer, openCopy: OpenCopy, playOn?: PlayOn): PlayerSession {
  const { links, release } = copyFirst(server, openCopy);
  const session = playerSession(startAt, links, playOn);
  return {
    ...session,
    stop() {
      session.stop();
      release();
    },
  };
}
