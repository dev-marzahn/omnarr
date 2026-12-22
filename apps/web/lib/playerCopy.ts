import type { OfflineAudio, ViewerPreferences } from '@omnarr/contracts';

import type { OfflinePlayback } from './offline/downloads';
import { pause, runWithin } from './offline/timing';
import { type PlayerLinks, type PlayerPlay, type PlayerSession, playerSession, type PlayOn } from './playerSession';
import type { PlayerAudio } from './playerStream';

export const ANSWERS_WITHIN_MS = 3_000;
const COPY_FILE_ID = 'copyOnThisPhone';

export type CopyServer = PlayerLinks & {
  reachable: () => boolean;
  preferences: () => Promise<ViewerPreferences | undefined>;
};

type SavePosition = PlayerLinks['savePosition'];

const SILENT = Symbol('silent');

const patience = (signal: AbortSignal): Promise<unknown> => pause(ANSWERS_WITHIN_MS, signal);

async function unlessSilent<T>(answer: Promise<T>, leaving: AbortSignal, silence = patience): Promise<T | typeof SILENT> {
  const wait = runWithin(leaving);
  try {
    return await Promise.race([answer, silence(wait.signal).then((): typeof SILENT => SILENT)]);
  } finally {
    wait.abort();
    wait.end();
  }
}

function newestPosition(save: SavePosition, reachable: () => boolean): { send: SavePosition; sendOrHold: SavePosition } {
  let unanswered = 0;
  let held: number | undefined;

  const send: SavePosition = async (seconds) => {
    held = undefined;
    unanswered++;
    try {
      return await save(seconds);
    } finally {
      unanswered--;
      if (unanswered === 0 && held !== undefined) void send(held).catch(() => undefined);
    }
  };

  return {
    send,
    async sendOrHold(seconds) {
      if (reachable() || unanswered === 0) return send(seconds);
      held = seconds;
      return undefined;
    },
  };
}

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
  const positions = newestPosition(server.savePosition, server.reachable);
  let playing: OfflinePlayback | undefined;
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

  return {
    links: {
      ...server,
      async play(failed) {
        const streamed = askServer(failed);
        const opened = storageSilent || failed.has(COPY_FILE_ID) ? undefined : await openUnlessSlowerThan(streamed);
        hold(opened && (await withCurrentPreferences(opened)));
        if (leaving.signal.aborted) hold(undefined);
        return playing ? { play: playOf(playing, server.switchesAudioInPlace) } : streamed;
      },
      async savePosition(seconds) {
        if (!playing) return positions.send(seconds);
        const saved = await unlessSilent(positions.sendOrHold(seconds), leaving.signal);
        return saved === SILENT ? undefined : saved;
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
