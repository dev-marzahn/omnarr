import { zid } from 'convex-helpers/server/zod4';
import { z } from 'zod';

import { Markers } from '../markers.ts';
import { AudioStream, ProbeContainer, VideoStream } from '../playback.ts';
import { LanguageCode } from '../release.ts';
import { LibraryKind, UnitKind, WorkKind } from './library.ts';
import { ViewerPreferences } from './preferences.ts';
import { TitleDetails } from './titleDetails.ts';

export const UnitWatch = z
  .object({
    watched: z.boolean(),
    resumeSeconds: z.number().nullable(),
  })
  .strict();
export type UnitWatch = z.infer<typeof UnitWatch>;

export const WorkWatch = z
  .object({
    watched: z.boolean(),
    progress: z.number().min(0).max(1).nullable(),
  })
  .strict();
export type WorkWatch = z.infer<typeof WorkWatch>;

export const ViewerUnitStateName = z.enum(['playable', 'preparing', 'comingSoon', 'airs', 'noAirDate']);
export type ViewerUnitStateName = z.infer<typeof ViewerUnitStateName>;

const Airs = z.object({ name: z.literal('airs'), airDate: z.iso.date() }).strict();

export const ViewerUnitState = z.discriminatedUnion('name', [Airs, z.object({ name: ViewerUnitStateName.exclude(['airs']) }).strict()]);
export type ViewerUnitState = z.infer<typeof ViewerUnitState>;

export const PlayerWorkState = z.discriminatedUnion('name', [
  Airs,
  z.object({ name: z.enum([...ViewerUnitStateName.exclude(['airs']).options, 'nothingYet']) }).strict(),
]);
export type PlayerWorkState = z.infer<typeof PlayerWorkState>;

export const PlayerWorkHead = z
  .object({
    workId: zid('works'),
    kind: WorkKind,
    title: z.string(),
    year: z.number().optional(),
    posterUrl: z.string().optional(),
    backdropUrl: z.string().optional(),
  })
  .strict();
export type PlayerWorkHead = z.infer<typeof PlayerWorkHead>;

const cardFields = PlayerWorkHead.omit({ kind: true, backdropUrl: true }).extend({ watch: WorkWatch, state: PlayerWorkState }).shape;

export const PlayerSeriesCard = z.object({ ...cardFields, kind: z.literal('series'), seasons: z.number() }).strict();
export const PlayerMovieCard = z.object({ ...cardFields, kind: z.literal('movie'), durationSeconds: z.number().nullable() }).strict();
export const PlayerWorkCard = z.discriminatedUnion('kind', [PlayerSeriesCard, PlayerMovieCard]);
export type PlayerWorkCard = z.infer<typeof PlayerWorkCard>;

export const PlayerLibraryRequest = z.object({ kind: LibraryKind });
export type PlayerLibraryRequest = z.infer<typeof PlayerLibraryRequest>;

export const PlayerLibrary = z.object({ works: z.array(PlayerWorkCard) }).strict();
export type PlayerLibrary = z.infer<typeof PlayerLibrary>;

export const PlayerUnitRow = z
  .object({
    unitId: zid('units'),
    kind: UnitKind,
    season: z.number().optional(),
    episode: z.number().optional(),
    title: z.string().optional(),
    overview: z.string().optional(),
    stillUrl: z.string().optional(),
    airDate: z.iso.date().optional(),
    durationSeconds: z.number().nullable(),
    watch: UnitWatch,
    state: ViewerUnitState,
  })
  .strict();
export type PlayerUnitRow = z.infer<typeof PlayerUnitRow>;

export const PlaySourceFormat = z
  .object({
    container: ProbeContainer,
    heightClass: z.number(),
    bitRateKbps: z.number().optional(),
    video: VideoStream.pick({ codec: true, profile: true, bitDepth: true, hdr: true }).strict(),
    audio: AudioStream.pick({ codec: true, channels: true }).strict().optional(),
  })
  .strict();
export type PlaySourceFormat = z.infer<typeof PlaySourceFormat>;

export const PlayableSources = z
  .object({
    formats: z.array(PlaySourceFormat.nullable()).min(1),
    rungDue: z.boolean(),
  })
  .strict();
export type PlayableSources = z.infer<typeof PlayableSources>;

export const PlayerWorkRequest = z.object({ workId: zid('works') });
export type PlayerWorkRequest = z.infer<typeof PlayerWorkRequest>;

const workDetail = {
  overview: z.string().optional(),
  backdropUrl: z.string().optional(),
  units: z.array(PlayerUnitRow),
  nextUnitId: zid('units').optional(),
  nextPlayable: PlayableSources.optional(),
  details: TitleDetails,
};

export const PlayerWork = z.discriminatedUnion('kind', [
  PlayerSeriesCard.extend({ ...workDetail, endYear: z.int().optional() }).strict(),
  PlayerMovieCard.extend(workDetail).strict(),
]);
export type PlayerWork = z.infer<typeof PlayerWork>;

export const PlayerUnitRequest = z.object({ unitId: zid('units') });
export type PlayerUnitRequest = z.infer<typeof PlayerUnitRequest>;

export const PlayerUnitCard = PlayerUnitRow.extend({ work: PlayerWorkHead }).strict();
export type PlayerUnitCard = z.infer<typeof PlayerUnitCard>;

export const PlayerUnit = PlayerUnitCard.extend({ details: TitleDetails, playable: PlayableSources.optional() }).strict();
export type PlayerUnit = z.infer<typeof PlayerUnit>;

export const PlayerNext = z.discriminatedUnion('name', [
  z.object({ name: z.literal('nothing') }).strict(),
  z.object({ name: z.literal('seriesDone') }).strict(),
  z.object({ name: z.literal('episode'), unit: PlayerUnitRow, playable: PlayableSources.optional() }).strict(),
]);
export type PlayerNext = z.infer<typeof PlayerNext>;

export const HOME_ROW_CARDS = 20;

export const PlayerRecentlyAdded = z
  .object({
    work: PlayerWorkCard,
    newest: PlayerUnitRow.pick({ unitId: true, season: true, episode: true }).strict(),
  })
  .strict();
export type PlayerRecentlyAdded = z.infer<typeof PlayerRecentlyAdded>;

export const PlayerLibraryRow = z
  .object({
    libraryId: zid('libraries'),
    kind: LibraryKind,
    name: z.string(),
    works: z.array(PlayerWorkCard).max(HOME_ROW_CARDS),
  })
  .strict();
export type PlayerLibraryRow = z.infer<typeof PlayerLibraryRow>;

export const PlayerHome = z
  .object({
    continueWatching: z.array(PlayerUnitCard).max(HOME_ROW_CARDS),
    nextUp: z.array(PlayerUnitCard).max(HOME_ROW_CARDS),
    recentlyAdded: z.array(PlayerRecentlyAdded).max(HOME_ROW_CARDS),
    libraries: z.array(PlayerLibraryRow),
  })
  .strict();
export type PlayerHome = z.infer<typeof PlayerHome>;

export const PlaySubtitle = z
  .object({
    url: z.string(),
    label: z.string(),
    language: LanguageCode.optional(),
    default: z.boolean(),
    forced: z.boolean(),
    hearingImpaired: z.boolean(),
  })
  .strict();
export type PlaySubtitle = z.infer<typeof PlaySubtitle>;

export const PlayAudio = z
  .object({
    remuxUrl: z.string(),
    language: LanguageCode.optional(),
    channels: z.number(),
    title: z.string().optional(),
    default: z.boolean(),
    inPlainFile: z.boolean(),
  })
  .strict();
export type PlayAudio = z.infer<typeof PlayAudio>;

export const PlaySource = z.object({ fileId: z.string(), url: z.string(), format: PlaySourceFormat.nullable() }).strict();
export type PlaySource = z.infer<typeof PlaySource>;

export const PlayDto = z
  .object({
    sources: z.array(PlaySource).min(1),
    rungDue: z.boolean(),
    subtitles: z.array(PlaySubtitle),
    audio: z.array(PlayAudio),
    preferences: ViewerPreferences,
    linksExpireInMs: z.number().positive(),
    durationSeconds: z.number().nullable(),
    markers: Markers,
    resumeSeconds: z.number().nullable(),
    watched: z.boolean(),
  })
  .strict();
export type PlayDto = z.infer<typeof PlayDto>;

export const PlayRefusal = z.enum(['notPlayable', 'streamNotSetUp']);
export type PlayRefusal = z.infer<typeof PlayRefusal>;

export const PlayResult = z.union([z.object({ play: PlayDto }).strict(), z.object({ error: PlayRefusal }).strict()]);
export type PlayResult = z.infer<typeof PlayResult>;

export const OfflineAudio = PlayAudio.omit({ remuxUrl: true }).strict();
export type OfflineAudio = z.infer<typeof OfflineAudio>;

export const OfflineSource = PlaySource.extend({ sizeBytes: z.number().int().nonnegative(), audio: z.array(OfflineAudio) }).strict();
export type OfflineSource = z.infer<typeof OfflineSource>;

export const OfflineLinks = PlayDto.pick({ subtitles: true, preferences: true, durationSeconds: true, markers: true })
  .extend({ sources: z.array(OfflineSource).min(1) })
  .strict();
export type OfflineLinks = z.infer<typeof OfflineLinks>;

export const OfflineLinksResult = z.union([z.object({ links: OfflineLinks }).strict(), z.object({ error: PlayRefusal }).strict()]);
export type OfflineLinksResult = z.infer<typeof OfflineLinksResult>;

export const SavePositionRequest = z.object({ unitId: zid('units'), seconds: z.number().nonnegative() });
export type SavePositionRequest = z.infer<typeof SavePositionRequest>;

export const SetWatchedRequest = z.object({ unitId: zid('units'), watched: z.boolean() });
export type SetWatchedRequest = z.infer<typeof SetWatchedRequest>;

export const WatchResult = z.union([UnitWatch, z.object({ error: z.literal('notPlayable') }).strict()]);
export type WatchResult = z.infer<typeof WatchResult>;

export const OFFLINE_WATCH_ENTRIES_CAP = 100;

const recordedAt = { at: z.number() };

export const OfflinePosition = SavePositionRequest.extend(recordedAt).strict();
export type OfflinePosition = z.infer<typeof OfflinePosition>;

export const OfflineMark = SetWatchedRequest.extend(recordedAt).strict();
export type OfflineMark = z.infer<typeof OfflineMark>;

export const OfflineWatchEntry = z.union([OfflinePosition, OfflineMark]);
export type OfflineWatchEntry = z.infer<typeof OfflineWatchEntry>;

export const SaveOfflineWatchRequest = z.object({ entries: z.array(OfflineWatchEntry).max(OFFLINE_WATCH_ENTRIES_CAP) });
export type SaveOfflineWatchRequest = z.infer<typeof SaveOfflineWatchRequest>;

export const OfflineWatchOutcome = z.enum(['saved', 'keptServer', 'notInLibrary']);
export type OfflineWatchOutcome = z.infer<typeof OfflineWatchOutcome>;

export const SaveOfflineWatchResult = z.array(OfflineWatchOutcome);
export type SaveOfflineWatchResult = z.infer<typeof SaveOfflineWatchResult>;

export const DELETED_ACCOUNTS_CAP = 20;

export const DeletedAccountsRequest = z.object({ viewerIds: z.array(z.string()).max(DELETED_ACCOUNTS_CAP) });
export type DeletedAccountsRequest = z.infer<typeof DeletedAccountsRequest>;

export const DeletedAccounts = z.array(z.string());
export type DeletedAccounts = z.infer<typeof DeletedAccounts>;
