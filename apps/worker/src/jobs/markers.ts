import { type Marker, type Markers, type MarkersJobFile, MarkersPayload, type MarkersResult } from '@omnarr/contracts';

import { type DataLayout, toLocal } from '../fs/layout.ts';
import { inodeOf, statIfExists } from '../fs/space.ts';
import { chapterMarkers } from '../media/chapters.ts';
import { type Fingerprint, POINT_SECONDS } from '../media/fingerprint.ts';
import { FingerprintCache } from '../media/fingerprintCache.ts';
import { LONGEST_MARKER_SECONDS, type MarkerKind, SEARCH_WINDOW, type Window } from '../media/markerRules.ts';
import { sharedStretches, type Stretch } from '../media/sharedStretches.ts';
import type { Timeline } from '../media/timeline.ts';
import { type JobHandler, JobFailure } from '../runtime/lease.ts';

export type MarkersDeps = {
  layout: DataLayout;
  readTimeline: (path: string, signal: AbortSignal) => Promise<Timeline>;
  fingerprint: (path: string, audioStream: number, window: Window, signal: AbortSignal) => Promise<Fingerprint>;
  log: (message: string) => void;
};

export const MARKERS_STEP = {
  chapters: 'Reading the chapters',
  audio: 'Reading the audio',
  comparing: 'Comparing the episodes',
} as const;

type ReadableFile = MarkersJobFile & { timeline: Timeline; fromChapters: Markers };
type CheckedFile = ReadableFile | (MarkersJobFile & { timeline: undefined });

type AudioSearch = { heard: ReadonlySet<string>; found: ReadonlyMap<string, Stretch> };

const isReadable = (file: CheckedFile): file is ReadableFile => file.timeline !== undefined;

async function unlessUnreadable<T>(reading: Promise<T>): Promise<T | undefined> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof JobFailure && error.code === 'fakeOrWrongContent') return undefined;
    throw error;
  }
}

function fingerprintMarker(kind: MarkerKind, { from, to }: Stretch, { durationSeconds }: Timeline): Marker {
  const { startSeconds } = SEARCH_WINDOW[kind](durationSeconds);
  return { startSeconds: startSeconds + from * POINT_SECONDS, endSeconds: startSeconds + to * POINT_SECONDS, source: 'fingerprint' };
}

export function markersHandler({ layout, readTimeline, fingerprint, log }: MarkersDeps): JobHandler {
  const cache = new FingerprintCache(layout.fingerprints);
  return async (job, { signal, progress }): Promise<MarkersResult> => {
    const { workKind, files } = MarkersPayload.parse(job.payload);

    const check = async (file: MarkersJobFile): Promise<CheckedFile> => {
      const path = toLocal(layout, file.path);
      const info = await statIfExists(path);
      const timeline = info && inodeOf(info) === file.inode ? await unlessUnreadable(readTimeline(path, signal)) : undefined;
      return timeline ? { ...file, timeline, fromChapters: chapterMarkers(timeline, workKind) } : { ...file, timeline };
    };

    const needsAudio = (file: CheckedFile, kind: MarkerKind): file is ReadableFile =>
      workKind === 'series' && file.needsMarkers && isReadable(file) && !file.fromChapters[kind];

    const printOf = async (file: CheckedFile, kind: MarkerKind): Promise<Fingerprint | undefined> => {
      const kept = await cache.read(file, kind);
      if (kept || !isReadable(file) || file.timeline.audioStream === undefined) return kept;
      const { audioStream, durationSeconds } = file.timeline;
      const print = await unlessUnreadable(fingerprint(toLocal(layout, file.path), audioStream, SEARCH_WINDOW[kind](durationSeconds), signal));
      if (print) await cache.write(file, kind, print);
      return print;
    };

    const searchAudio = async (season: readonly CheckedFile[], kind: MarkerKind): Promise<AudioSearch> => {
      const prints = new Map<string, Fingerprint>();
      if (season.some((file) => needsAudio(file, kind)))
        for (const [index, file] of season.entries()) {
          signal.throwIfAborted();
          progress(index / season.length, MARKERS_STEP.audio);
          const print = await printOf(file, kind);
          if (print) prints.set(file.fileId, print);
        }
      const found = await sharedStretches(prints, {
        longestSeconds: LONGEST_MARKER_SECONDS[kind],
        signal,
        onProgress: (fraction) => progress(fraction, MARKERS_STEP.comparing),
      });
      return { heard: new Set(prints.keys()), found };
    };

    const checked: CheckedFile[] = [];
    for (const [index, file] of files.entries()) {
      signal.throwIfAborted();
      progress(index / files.length, MARKERS_STEP.chapters);
      checked.push(await check(file));
    }
    const searches: Record<MarkerKind, AudioSearch> = { intro: await searchAudio(checked, 'intro'), credits: await searchAudio(checked, 'credits') };

    const markerOf = (file: ReadableFile, kind: MarkerKind): Marker | undefined => {
      const stretch = searches[kind].found.get(file.fileId);
      return file.fromChapters[kind] ?? (stretch && fingerprintMarker(kind, stretch, file.timeline));
    };
    const wasHeard = (file: ReadableFile, kind: MarkerKind) => !needsAudio(file, kind) || searches[kind].heard.has(file.fileId);

    const wanted = checked.filter((file) => file.needsMarkers);
    const reported = wanted.filter(isReadable).filter((file) => wasHeard(file, 'intro') && wasHeard(file, 'credits'));
    if (reported.length < wanted.length) log(`job ${job.jobId}: ${wanted.length - reported.length} of ${wanted.length} files couldn't be read`);
    await cache.deleteUnused();
    return {
      class: 'markers',
      files: reported.map((file) => {
        const intro = markerOf(file, 'intro');
        const credits = markerOf(file, 'credits');
        return { fileId: file.fileId, markers: { ...(intro ? { intro } : {}), ...(credits ? { credits } : {}) } };
      }),
    };
  };
}
