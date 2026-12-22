import { JobFailure } from '../runtime/lease.ts';
import { ffprobe, type FfprobeOutput, STREAM_ARGS, summarize } from './probe.ts';

export type Chapter = { startSeconds: number; endSeconds: number; title: string };

export type Timeline = { durationSeconds: number; chapters: Chapter[]; audioStream: number | undefined };

type FfprobeChapter = { start_time: string; end_time: string; tags?: { title?: string } };

export async function readTimeline(path: string, signal: AbortSignal): Promise<Timeline> {
  const output = await ffprobe<FfprobeOutput & { chapters: FfprobeChapter[] }>([...STREAM_ARGS, '-show_chapters'], path, signal);
  const { durationMs, streams } = summarize(output);
  if (durationMs === undefined) throw new JobFailure('fakeOrWrongContent', `${path} has no duration.`);
  const audio = streams.filter((stream) => stream.kind === 'audio');
  return {
    durationSeconds: durationMs / 1000,
    chapters: output.chapters.map(({ start_time, end_time, tags }) => ({
      startSeconds: Number(start_time),
      endSeconds: Number(end_time),
      title: tags?.title ?? '',
    })),
    audioStream: (audio.find((stream) => stream.default) ?? audio[0])?.index,
  };
}
