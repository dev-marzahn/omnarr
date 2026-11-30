import { languageName, type LanguageCode, type PlayResult, type PlaySubtitle } from '@omnarr/contracts';
import type { StreamTarget } from '@omnarr/contracts/stream';

import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { durationSecondsOf, primaryFileOf } from '../library/primary';
import { streamSigner } from '../stream/sign';
import { unitWatch, watchStateOf } from './watch';

type SubtitleTrack = Omit<PlaySubtitle, 'url'> & { target: StreamTarget };

type TrackTraits = { language: LanguageCode | 'und' | undefined; forced: boolean; hearingImpaired: boolean };

const labelOf = ({ language, forced, hearingImpaired }: TrackTraits): string =>
  [languageName(language), ...(forced ? ['forced'] : []), ...(hearingImpaired ? ['SDH'] : [])].join(' ');

const knownLanguage = (language: LanguageCode | 'und' | undefined): { language?: LanguageCode } =>
  language === undefined || language === 'und' || language === 'multi' ? {} : { language };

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
  }));
  return [...embedded, ...sidecars];
}

export async function playInfo(ctx: QueryCtx, viewerId: string, unitId: Id<'units'>, now: number): Promise<PlayResult> {
  const file = await primaryFileOf(ctx, unitId);
  if (!file) return { error: 'notPlayable' };
  const signer = streamSigner(now);
  if (!signer) return { error: 'streamNotSetUp' };
  const { sign, expiresAt } = signer;
  const [fileUrl, subtitles] = await Promise.all([
    sign({ viewerId, path: file.path, kind: 'file' }),
    Promise.all(subtitleTracksOf(file, viewerId).map(async ({ target, ...track }): Promise<PlaySubtitle> => ({ ...track, url: await sign(target) }))),
  ]);
  const durationSeconds = durationSecondsOf(file);
  const { watched, resumeSeconds } = unitWatch(await watchStateOf(ctx, viewerId, unitId), durationSeconds);
  return { play: { fileUrl, subtitles, linksExpireInMs: expiresAt - now, durationSeconds, resumeSeconds, watched } };
}
