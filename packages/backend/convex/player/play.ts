import {
  heightClass,
  languageName,
  type LanguageCode,
  type OfflineLinksResult,
  type OfflineSource,
  type PlayableSources,
  type PlayAudio,
  type PlayRefusal,
  type PlayResult,
  type PlaySource,
  type PlaySourceFormat,
  type PlaySubtitle,
} from '@omnarr/contracts';
import type { StreamTarget } from '@omnarr/contracts/stream';

import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { live, pendingRungsOf, withJobs } from '../lib/renditions';
import { durationSecondsOf, primaryFileOf } from '../library/primary';
import { type StreamSigner, streamSigner } from '../stream/sign';
import { preferencesOf } from './preferences';
import { unitWatch, watchStateOf } from './watch';

type SubtitleTrack = Omit<PlaySubtitle, 'url'> & { target: StreamTarget };
type AudioTrack = Omit<PlayAudio, 'remuxUrl'> & { target: StreamTarget };

type TrackTraits = { language: LanguageCode | 'und' | undefined; forced: boolean; hearingImpaired: boolean };

const labelOf = ({ language, forced, hearingImpaired }: TrackTraits): string =>
  [languageName(language), ...(forced ? ['forced'] : []), ...(hearingImpaired ? ['SDH'] : [])].join(' ');

const knownLanguage = (language: LanguageCode | 'und' | undefined): { language?: LanguageCode } =>
  language === undefined || language === 'und' || language === 'multi' ? {} : { language };

type PlayableFiles = { files: [primary: Doc<'files'>, ...rungs: Doc<'files'>[]]; rungDue: boolean };

type RungVersion = Extract<Doc<'fileVersions'>, { kind: 'rung' }>;

const bitRateKbpsOf = ({ probe, sizeBytes }: Doc<'files'>): number | undefined =>
  probe?.bitRateKbps ?? (probe?.durationMs ? Math.round((sizeBytes * 8) / probe.durationMs) : undefined);

function sourceFormatOf(file: Doc<'files'>): PlaySourceFormat | null {
  const { probe } = file;
  const video = probe?.streams.find((stream) => stream.kind === 'video');
  if (!probe || !video) return null;
  const audio = probe.streams.find((stream) => stream.kind === 'audio');
  const bitRateKbps = bitRateKbpsOf(file);
  return {
    container: probe.container,
    heightClass: heightClass(video),
    ...(bitRateKbps === undefined ? {} : { bitRateKbps }),
    video: { codec: video.codec, ...(video.profile === undefined ? {} : { profile: video.profile }), bitDepth: video.bitDepth, hdr: video.hdr },
    ...(audio && { audio: { codec: audio.codec, channels: audio.channels } }),
  };
}

function subtitleTracksOf(file: Doc<'files'>, viewerId: string): SubtitleTrack[] {
  const embedded = (file.probe?.streams ?? []).flatMap((stream) =>
    stream.kind === 'subtitle' && stream.format === 'text'
      ? [
          {
            target: { viewerId, path: file.path, kind: 'subtitle' as const, track: stream.index },
            label: labelOf({ language: stream.language, forced: stream.forced, hearingImpaired: stream.hearingImpaired }),
            ...knownLanguage(stream.language),
            default: stream.default,
            forced: stream.forced,
            hearingImpaired: stream.hearingImpaired,
          },
        ]
      : [],
  );
  const sidecars = (file.sidecars ?? []).map((sidecar) => ({
    target: { viewerId, path: sidecar.path, kind: 'subtitle' as const },
    label: labelOf({ language: sidecar.language, forced: sidecar.forced, hearingImpaired: sidecar.sdh }),
    ...knownLanguage(sidecar.language),
    default: false,
    forced: sidecar.forced,
    hearingImpaired: sidecar.sdh,
  }));
  return [...embedded, ...sidecars];
}

function audioTracksOf(file: Doc<'files'>, viewerId: string): AudioTrack[] {
  const audio = (file.probe?.streams ?? []).filter((stream) => stream.kind === 'audio');
  const heardInPlainFile = audio.find((stream) => stream.default) ?? audio[0];
  return audio.map((stream) => ({
    target: { viewerId, path: file.path, kind: 'file', audio: stream.index },
    ...knownLanguage(stream.language),
    channels: stream.channels,
    ...(stream.title === undefined ? {} : { title: stream.title }),
    default: stream.default,
    inPlainFile: stream === heardInPlainFile,
  }));
}

async function readyRungFilesOf(ctx: QueryCtx, unitId: Id<'units'>, primary: Doc<'files'>): Promise<Doc<'files'>[]> {
  const versions = await ctx.db
    .query('fileVersions')
    .withIndex('by_unit', (q) => q.eq('unitId', unitId))
    .collect();
  const rungsTallestFirst = versions
    .filter((version): version is RungVersion => version.kind === 'rung' && version.primaryFileId === primary._id)
    .sort((a, b) => b.height - a.height);
  const files = await Promise.all(rungsTallestFirst.map((version) => ctx.db.get(version.fileId)));
  return files.filter((file): file is Doc<'files'> => file !== null && file.missingSince === undefined);
}

async function rungDueOf(ctx: QueryCtx, primaryFileId: Id<'files'>): Promise<boolean> {
  return (await withJobs(ctx, await pendingRungsOf(ctx, primaryFileId).collect())).some(live);
}

async function playableFilesOf(ctx: QueryCtx, unitId: Id<'units'>): Promise<PlayableFiles | null> {
  const primary = await primaryFileOf(ctx, unitId);
  if (!primary) return null;
  const [rungs, rungDue] = await Promise.all([readyRungFilesOf(ctx, unitId, primary), rungDueOf(ctx, primary._id)]);
  return { files: [primary, ...rungs], rungDue };
}

export async function playableSourcesOf(ctx: QueryCtx, unitId: Id<'units'>): Promise<PlayableSources | null> {
  const playable = await playableFilesOf(ctx, unitId);
  return playable && { formats: playable.files.map(sourceFormatOf), rungDue: playable.rungDue };
}

type SignedFiles = PlayableFiles & { signer: StreamSigner };

async function signedFilesOf(ctx: QueryCtx, unitId: Id<'units'>, now: number): Promise<SignedFiles | { error: PlayRefusal }> {
  const playable = await playableFilesOf(ctx, unitId);
  if (!playable) return { error: 'notPlayable' };
  const signer = streamSigner(now);
  return signer ? { ...playable, signer } : { error: 'streamNotSetUp' };
}

const signedSource = async (file: Doc<'files'>, viewerId: string, { sign }: StreamSigner): Promise<PlaySource> => ({
  fileId: file._id,
  url: await sign({ viewerId, path: file.path, kind: 'file' }),
  format: sourceFormatOf(file),
});

const signedSubtitles = (file: Doc<'files'>, viewerId: string, { sign }: StreamSigner): Promise<PlaySubtitle[]> =>
  Promise.all(subtitleTracksOf(file, viewerId).map(async ({ target, ...track }) => ({ ...track, url: await sign(target) })));

export async function offlineLinksOf(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>, now: number): Promise<OfflineLinksResult> {
  const signed = await signedFilesOf(ctx, unitId, now);
  if ('error' in signed) return signed;
  const { files, signer } = signed;
  const [primary] = files;
  const [sources, subtitles, preferences] = await Promise.all([
    Promise.all(
      files.map(async (file): Promise<OfflineSource> => ({
        ...(await signedSource(file, viewerId, signer)),
        sizeBytes: file.sizeBytes,
        audio: audioTracksOf(file, viewerId).map(({ target: _target, ...track }) => track),
      })),
    ),
    signedSubtitles(primary, viewerId, signer),
    preferencesOf(ctx, viewerId),
  ]);
  return { links: { sources, subtitles, preferences, durationSeconds: durationSecondsOf(primary) } };
}

export async function playInfo(ctx: MutationCtx, viewerId: string, unitId: Id<'units'>, now: number): Promise<PlayResult> {
  const signed = await signedFilesOf(ctx, unitId, now);
  if ('error' in signed) return signed;
  const { files, rungDue, signer } = signed;
  const [primary] = files;
  const [sources, subtitles, audio, preferences] = await Promise.all([
    Promise.all(files.map((file) => signedSource(file, viewerId, signer))),
    signedSubtitles(primary, viewerId, signer),
    Promise.all(audioTracksOf(primary, viewerId).map(async ({ target, ...track }): Promise<PlayAudio> => ({ ...track, remuxUrl: await signer.sign(target) }))),
    preferencesOf(ctx, viewerId),
  ]);
  if (!primary.everPlayed) await ctx.db.patch(primary._id, { everPlayed: true });
  const durationSeconds = durationSecondsOf(primary);
  const { watched, resumeSeconds } = unitWatch(await watchStateOf(ctx, viewerId, unitId), durationSeconds);
  return {
    play: { sources, rungDue, subtitles, audio, preferences, linksExpireInMs: signer.expiresAt - now, durationSeconds, resumeSeconds, watched },
  };
}
