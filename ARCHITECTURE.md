# Architecture

How omnarr is put together: the processes it runs, the data it keeps, and
the path a release takes from an indexer search to a file that plays in
omnarr's Player. `CONTRIBUTING.md` has the build, test and engineering rules; this
file is the map.

## The rule everything follows

**Convex owns pipeline state.** The worker handles downloads, imports and
media preparation. It reports results through Convex functions that update
the library, pipeline and job queue. Setup and streaming run as separate
services from the same worker image.

## Components

```text
                        Browser (Nuxt + Nuxt UI)
                                 │  WebSocket (admin or Viewer session)
                                 ▼
┌───────────────────────── Convex backend ─────────────────────────┐
│ public queries, mutations and actions: wrappers and results      │
│ internal mutations: state machines, job queue, events, Issues    │
│ actions: indexers (Newznab, Torznab, Nyaa), TMDB, TheXEM,        │
│          Anime-Lists, Sonarr scene mappings, GitHub releases     │
│ crons: RSS, supervision, backfill, upgrades, metadata, retention │
└──────────────────────────────▲───────────────────────────────────┘
                               │  WebSocket: job queue subscription, claim,
                               │  heartbeat, complete, fail (worker token)
                     ┌─────────┴─────────┐
                     │      Worker       │── ffmpeg, ffprobe, unar
                     │ (one per install) │── /data
                     └────┬─────────┬────┘
                          │         │   internal Docker network
                        NZBGet  qBittorrent
                               (via gluetun in the VPN layout)
```

`compose.yml` runs these services:

| Service       | Image              | What it does                                                                                                     |
| ------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `setup`       | the worker image   | One-shot, before everything else: generates secrets, creates the `/data` tree, writes the clients' first config. |
| `backend`     | `packages/backend` | A self-hosted Convex deployment with omnarr's functions.                                                         |
| `worker`      | `apps/worker`      | Runs jobs and watches the download clients.                                                                      |
| `stream`      | the worker image   | Serves library files, rungs and WebVTT subtitles to the Player over signed URLs (read-only `/data`).             |
| `web`         | `apps/web`         | The Nuxt app (admin UI and web Player) on port 3000.                                                             |
| `nzbget`      | upstream           | Usenet downloads, configured and driven by the worker over its API.                                              |
| `qbittorrent` | upstream           | Torrent downloads, the same way over its WebUI API.                                                              |

`compose.vpn.yml` adds `gluetun` and puts qBittorrent inside its network
namespace, so torrent traffic stops when the tunnel drops.

### Convex backend (`packages/backend/convex`)

The backend holds the library and every pipeline state machine. The
public functions the web app calls are in `api/`, `devices/` and `sites/`;
the worker's are in `jobs/`, `sites/`, `scan/`, `library/` and
`watchImport/`. See [the contracts rule](CONTRIBUTING.md#the-contracts-rule)
for caller checks, exceptions and return schemas.

Convex actions make only these outside calls: indexer searches, RSS and
connection tests (`indexers/`), [TMDB requests and images](#existing-media-and-metadata) (`metadata/`),
numbering data from TheXEM, Anime-Lists and Sonarr's scene mappings
(`mapping/`), and the update check against
GitHub releases (`updates.ts`). They never call a download client or read
`/data`, and reach the worker only through the job queue.

Scheduled work is in `crons.ts`: RSS every 5 minutes, job supervision
every 30 seconds, a sweep every 5 minutes that ends searches whose action
stopped, a daily backfill search, a weekly upgrade search, the
hourly metadata tick, the daily site-definition sync, the daily update
check, the daily check for a scheduled scan, a check every 6 hours for
library files missing from disk, a pass every 5 minutes over the seasons and
films due their [one check for intros and credits](#the-run), a purge of
expired TV sign-in codes, and retention for candidates, artifacts and
finished runs.

Schema changes ship with migrations in `migrations/`; default data such as
the shipped release profiles ships as reference seeds in `referenceSeeds/`.

### Worker (`apps/worker`)

One worker runs per installation. It:

- connects with a handshake that checks its protocol version against the
  backend's (`worker.ts`); on a mismatch it claims nothing and retries
  every minute, and the web app shows a banner;
- subscribes to a reactive job queue and claims jobs per class, with a
  lease that its heartbeat renews every 20 seconds (`runtime/lease.ts`,
  `runtime/heartbeat.ts`);
- runs each [job class](packages/contracts/src/kinds.ts)'s handler: `download.submit`, `import`, `prepare`,
  `rung`, `markers` (finding intros and credits), `maintenance` and
  `indexer` (a request for a site-definition indexer) in `jobs/`, and
  `watchImport` (watch history read from a Jellyfin database) in
  `watchImport/`;
- reconciles client configuration and downloads every 30 seconds, with a
  separate progress poll every 5 seconds for active downloads
  (`worker.ts`, `runtime/reconcile.ts`);
- writes VPN settings to the `./vpn` bind mount and watches gluetun's
  control API (`runtime/vpnMonitor.ts`).

The worker reports `/data` storage on handshake and heartbeat. The backend
(`jobs/worker.ts`) raises `storageUnavailable` for an unwritable area or
if the areas used for renames span devices. Downloads need write access
but don't take part in the device comparison. See the
[filesystem requirements](docs/install.md#requirements).

Client adapters are in `clients/`, media tools in `media/`, the `/data`
layout and placement in `fs/`, NZB and torrent fetching in `release/`,
gluetun's settings files in `vpn/`, the site-definition engine in `sites/`,
the existing-media walk in `scan/`, and the stream server in `stream/`. The
worker image also carries the setup container's code (`setup/`).

### Web app (`apps/web`)

Nuxt with Nuxt UI, talking to Convex over a WebSocket with a Better Auth
session. Pages are in `pages/` (library, items, scan, issues, settings,
system, about, the first-run setup, sign-in, the account, approving a TV's
sign-in code in `link.vue`, the Player in `watch/` and the TV screens in
`tv/`); the formatting and state logic the pages
share lives in `lib/`, with its unit tests in `test/`. The web app reads
only DTOs and calls only public functions.

**Offline downloads.** On an Android phone or an iPhone, a Viewer can
download an episode or a movie and play it from the phone. The feature is
behind the `offlineDownloads` flag (see
[Feature flags](CONTRIBUTING.md#feature-flags)). `downloadsHere()` in
`lib/offline/here.ts` checks the flag and the device. Pages and the Player
reach downloads through `composables/useOffline.ts`; the code behind it is
in `lib/offline/`.

- **Storage.** The video is a file in the browser's origin private file
  system, in the directory `offline` (`files.ts`). The IndexedDB database
  `omnarr-offline` (`database.ts`) holds a record per Viewer and Unit
  (`record.ts`) with the number of bytes stored, where the file's intro and
  credits are, and the Viewer's watch state. The database also holds the
  title's subtitles and picture, and the watch state that waits to be sent.
  Browsers allow the origin private file system only in a secure context, so
  downloads need omnarr's HTTPS address.
- **Links.** The public mutation `api.player.offlineLinks` returns signed
  stream-service URLs for the Unit's primary, its Rungs and its subtitles,
  and the times of the intro and credits. `pick.ts` chooses the video file.
  The links expire, so every attempt to download or resume asks for fresh
  ones (`attempt.ts`). Each attempt also updates the times in the record, as
  long as the server still has the same file at the same size.
- **Download and resume.** `queue.ts` downloads one title at a time, in one
  tab, while omnarr is on screen. A web worker (`offline.worker.ts`,
  `transfer.ts`) fetches the video in byte ranges and records how much is
  safely on the phone. After a lost connection or a return to omnarr, the
  download continues from the last recorded byte. If the file's size on the
  server changed, the download starts over. If the server no longer offers
  the file, the download starts over with another one, or stops if there is
  none the phone can play.
- **Playback.** The Player (`lib/playerCopy.ts`) uses the download when it is
  finished and its file is still complete on the phone, even if the server
  no longer has the title or doesn't answer. Without a usable download the
  Player streams. It also streams if the download fails to play, or if the
  phone's storage is slow to open the file and the server answers first.
- **Keeping watch state.** Where `downloadsHere()` is true, omnarr stores every
  position and watched mark on the phone first (`watch.ts`), also with a
  connection and for streamed titles. It stores the time of each change by the
  phone's clock. The store `waitingWatch` in `omnarr-offline` has a row per
  Viewer and Unit with what the server doesn't have yet: the newest position
  and the mark made before it, or the newest mark alone. The row survives
  closing omnarr, signing out and removing the download. If the phone's storage
  fails or takes longer than 3 seconds, the change goes straight to the server.
  On other devices, and with the flag off, every change does.
- **Sending watch state.** While omnarr is open and the server can be reached,
  `watchSync.ts` sends what waits for the signed-in Viewer, oldest first, to
  `api.player.saveOfflineWatch`. It uses its own connection
  (`watchConnection.ts`), which signs in only as the Viewer who watched. What
  another Viewer left waiting stays until they sign in again. A row goes once
  the server has answered for it, also if the Unit has left the library. After
  a failed send, omnarr tries again 10 seconds later. When the page closes, the
  Player also sends the position straight to the server, but only if nothing
  waits for that title.
- **Which watch state wins.** The server (`player/offlineWatch.ts` in the
  backend) takes a change only if it was made after the last change to its own
  watch state for that Viewer and Unit. A time in the future counts as the time
  of arrival, so a phone clock that runs ahead can't block later plays. If the
  phone's clock runs behind, the server can refuse a change as older although it
  is the newest. `watchSync.ts` therefore saves a refused change again, with the
  server's time, if it was made since omnarr last started sending for this
  Viewer. Sending starts when omnarr opens with the server in reach, when the
  Viewer signs in, and when the server can be reached again. A refused change
  from before the last start is dropped, whether it was made with or without a
  connection. Once nothing waits for a downloaded title, its record on the phone
  takes the server's watch state, as long as the server can play the title.
- **Deleted accounts.** When omnarr opens, and each time the server can be
  reached again, `deletedViewers.ts` asks `api.player.deletedAccounts` which of
  the Viewers with data on the phone have had their account deleted. It asks
  even if another Viewer or nobody is signed in. It then deletes those Viewers'
  downloads, finished or not, and their unsent watch state. A failed request
  deletes nothing, and neither does a session that ended while the account still
  exists.
- **The web app on the phone.** Once omnarr has opened on the phone,
  `plugins/serviceWorker.client.ts` registers the service worker `/sw.js`.
  Every web image holds two service workers, which `modules/serviceWorker.ts`
  builds from `serviceWorker/keep.ts` and `serviceWorker/remove.ts`. On each
  request for `/sw.js`, `server/routes/sw.js.ts` picks one by the
  `offlineDownloads` flag, which follows the version and channel the container
  started with. With the flag on it is `keep.ts`, which keeps the web app's page
  and the build's files in a browser cache (`serviceWorker/keptApp.ts`). The
  page comes from the web server if it answers within a second, and from the
  phone if it doesn't or if the answer is a 404 or a server error. The other
  files come from the phone first.
- **A new release on the phone.** Each build has its own cache. The browser
  looks for a new build when omnarr opens, and omnarr asks it to look each time
  the server can be reached again. The new build is stored whole beside the old
  one. It takes over when no omnarr page is open, and deletes the older caches.
  A page the web server delivers in time is always the server's build, even
  before that.
- **Reaching the server.** `useServerReach()` in
  `composables/useServerReach.ts` says whether the server can be reached, by
  the rules in `lib/serverReach.ts`. It can't as soon as the phone reports no
  connection, or after 5 seconds without an answer. No answer means that the
  first page still waits for the server, the WebSocket is down or a mutation
  is unanswered. The server can be reached again once it answers.
- **Opening without a connection.** `lib/lastViewer.ts` remembers the last
  Viewer who was signed in on the phone. If the server can't be reached at the
  start, `middleware/auth.global.ts` opens `/watch/downloads` for a Viewer who
  has downloads. For one who has none, omnarr keeps trying the server. Once the
  server answers, omnarr is online without a reload, and goes to the sign-in
  page if the session has ended.
- **Signing out.** After a sign-out, the phone remembers the sign-out instead of
  the Viewer, even if the request never reaches the server. Without a
  connection, omnarr then opens to the sign-in page. The downloads, the unsent
  watch state and the kept web app stay on the phone, and the Viewer finds the
  downloads again after signing in. A session that the server ended is not a
  sign-out: without a connection, omnarr still opens to that Viewer's downloads.
- **Releases.** With the `offlineDownloads` flag off, the web app registers no
  service worker, and the server answers `/sw.js` with the one built from
  `serviceWorker/remove.ts`. On a phone that kept the web app while the flag was
  on, this service worker deletes the kept web app and unregisters itself.
  The web app forgets the remembered Viewer. The downloaded files and the unsent
  watch state stay.
- **Intro and credits.** The Player offers "Skip intro" and "Skip credits"
  on a downloaded copy at the times in its record, even while the server
  doesn't answer. A finished copy keeps the times of the file it stored when
  the server's file is replaced. A copy that finished before downloads
  stored these times plays without the skips.
- **The list "On this phone".** The page `/watch/downloads`
  (`pages/watch/downloads.vue`, with its logic in `lib/offlineList.ts`) shows
  only one Viewer's downloads, whether under way, failed or finished: the
  signed-in Viewer's or, until the server has answered whether there is a
  session, the remembered Viewer's. "On this phone" in the header of the
  Viewer pages (`layouts/player.vue`) opens it. Where `downloadsHere()` is
  false, the header has no such entry and the page redirects to `/watch`. A
  title's own page offers Play only while the server can play the title. Once
  the server can't, or the title left the library, the Viewer plays a finished
  download from the list.
- **iPhone Home Screen.** Before a download in an iPhone's browser tab,
  omnarr warns that the iPhone deletes downloads kept there after seven days
  without use. It suggests adding omnarr to the Home Screen and downloading
  there, until the Viewer chooses the tab anyway. The
  `apple-mobile-web-app-capable` tag asks iOS to open omnarr from the Home
  Screen as its own app instead of in a tab. `plugins/serviceWorker.client.ts`
  adds the tag to the page in the browser, only when the `offlineDownloads`
  flag is on.

### TV app (`apps/android`)

A Kotlin app for Android TV and Fire TV that asks for the server's address
and opens the web app's Player (`/watch`) in a WebView, with the remote's
keys passed to the page as key events. It holds no library state of its own.

### Shared packages

- `packages/contracts`: the Zod schemas for everything that crosses a
  process boundary: DTOs, job payloads and results, states and their
  transitions, failure codes with their retry policy and limits, and the
  protocol version. Convex validators are derived from these schemas, so
  the backend, worker and web app can't drift apart.
- `packages/parser`: the release-title parser. It turns a release name into
  a `ParsedRelease` (title, episodes, resolution, source, codecs, languages,
  group).
  Its golden corpus is in `test/golden/`.
- `packages/scoring`: matching a parsed release to Units, evaluating it
  against a release profile, ranking candidates, upgrade decisions, and
  predicting how much preparation a release will need.

## The library data model

The tables are defined in `packages/backend/convex/schema.ts`. The core of
the model:

- **Library**: two of them, Series (`/data/library/series`, which also
  holds anime) and Movies (`/data/library/movies`). Each has a playback
  profile (the format its devices direct-play) and a default release
  profile.
- **Work**: one series or movie (`works`). Anime is a numbering scheme on a
  series, not a separate kind. A Work's folder is set once, by its first
  import or by the scan, and never recomputed, so a title change at TMDB
  never splits a series folder.
- **Unit**: one episode, special or movie (`units`). Its document ID is its
  identity; TMDB, TVDB, IMDb and AniDB IDs are lookups in `externalIds`,
  never keys. `unitMappings` maps a Unit to the other numberings releases
  use (scene, TVDB, absolute, an AniDB entry, a TMDB episode group),
  with automatic projections from TMDB, TheXEM and Anime-Lists and
  support for manual entries. Each Unit
  carries a `derivedState` (wanted, searching, downloading, ready,
  notInTargetFormat and so on): `stateOfNewUnit` sets it when the Unit is
  created, and only `recomputeUnits` (both in `lib/derivedState.ts`)
  changes it.
- **Search attempt and candidate**: each search writes a `searchAttempts`
  row and one `candidates` row per release it saw, with its parsed title,
  score breakdown, and the reason it was picked or rejected. This is the
  decision record behind "why this release?".
- **Grab**: a release the pipeline acts on (`grabs`, with `grabUnits` for
  the Units it covers). One Grab is one workflow run. A Unit has at most one
  active Grab.
- **Download, import, rendition**: the steps of a Grab
  (`downloads`, `importJobs`) and the preparation of a file (`renditions`).
  Each has its own small state machine.
- **File**: one file on disk (`files`), linked to the Units it holds
  through `fileUnits` (multi-episode files and packs). `fileVersions` says
  what a file is to a Unit: `primary` (the one the Player plays), `staged`
  (waiting for a preparation or to move into the library), `original` (a
  source kept under `/data/originals` when the profile keeps originals),
  `alternate` (an earlier copy the library keeps on disk, including a
  missing file that came back beside the newer Primary that replaced it),
  or `rung` (a lower-resolution copy of a primary for the Player, under
  `/data/ladder`, never linked through `fileUnits`), and whether the file
  fits the library's playback profile. A file records where it came from
  (`download`, `scan` or `prepared`) and its intro and credits (`markers`).

Around the core: `jobs` (the worker's queue) with `jobProgress` and
`workerSessions`; `events`, a log that every state change appends to and
the timelines read, deleted only with its Work; `issues`, the failures raised to the
user with their fix actions; `blocklist`, per Work; `watchStates`, per
Viewer and Unit; and the configuration tables for indexers, download
clients, release and playback profiles, and metadata.

**State changes.** The state of a search attempt, Grab, download, import
or rendition changes only through `transition()` (`lib/stateMachine.ts`),
against the transitions declared in `packages/contracts/src/states.ts`,
and every change appends an event in the same transaction.

## The pipeline: from search to Player

### Searching

[Search triggers](packages/backend/convex/pipeline/search.ts) include subscribing to a Work, RSS, the daily
backfill, "Search now", a next-best search after a bad release, "Search
and pick", and the weekly upgrade search. The code is in
`packages/backend/convex/pipeline/`.

1. **Search** (`search.ts`, `searchAction.ts`). `groups.ts` groups a
   season above zero when the input includes all its Units and all are
   wanted. Specials in season zero get individual searches.
   An action per group asks each indexer, following a
   request plan that tries the most precise query first
   (`indexers/requestPlan.ts`). Each page of results is parsed, matched to
   Units and scored, and written as candidates.
2. **Pick** (`pick.ts`). When the last page is in, the candidates are
   ranked with `selectCandidates` from `packages/scoring`, and the ranking
   is walked: a candidate is taken when none of its Units is already taken
   or has an active Grab. One search can start several Grabs on disjoint
   Units, such as a season pack plus single episodes it doesn't cover.
   "Search and pick" stops here and lets the user choose.
3. **RSS** (`rss.ts`, `rssAction.ts`) reads each indexer's feed on its
   interval and matches new items against monitored Units, with no
   per-Unit search. **Backfill** (`backfill.ts`) takes the 200 Units searched
   longest ago each day and searches the wanted ones among them, as far as
   the indexers' background share of requests allows.

Indexers are adapters in `indexers/`: Newznab, Torznab and Nyaa run as
Convex actions. Indexers defined by Prowlarr-format site definitions run in
the worker's engine instead: the backend's relay (`indexers/relay.ts`)
enqueues an `indexer` job per request and waits for its answer.

The engine signs in to a private tracker before its first request and keeps
the session in the worker's memory (`apps/worker/src/sites/session.ts`), so
a restarted worker signs in again. The login itself is in the indexer's
settings in Convex. A session's cookies go only to the tracker's own hosts,
each to the host it belongs to, and never over plain HTTP once a request
started on HTTPS. Those hosts are the ones the definition names in its links,
its legacy links and the absolute addresses of its search and login paths
(`definitionHosts` in `sites/definition.ts`). A host that only a page or a
redirect names isn't one of them.

### The run

Each Grab starts one durable workflow run, `pipelineRun` in
`pipeline/workflow.ts`. Each worker step is a mutation that enqueues a job,
followed by a wait for that job's event:

```text
pipelineRun(grabId)
  steps.submitDownload   enqueue download.submit  → wait for the job
  (wait)                                          → wait for the download to finish
  steps.startImport      enqueue import           → wait for the job
  steps.finish           clear the active Grab, resolve Issues, decide preparation
```

- **download.submit** (`apps/worker/src/jobs/downloadSubmit.ts`) fetches
  the NZB or torrent and hands it to NZBGet or qBittorrent, tagged with the
  Grab's ID so a re-run finds it instead of submitting twice. The
  reconciler then reports the download's progress until it completes,
  fails or stalls.
- **import** (`jobs/import.ts`) extracts archives into `staging/<jobId>`,
  picks the videos to import, stages each by hard link or, where linking
  isn't possible, by copying, and probes it with ffprobe. For a series, the
  backend says which Units each file holds, unless you picked a release
  whose title or episode numbers didn't match the Unit you searched for;
  that one is imported as that Unit. For a movie, the worker takes
  the largest video. The download stays whole for seeding. The worker moves
  staged files into the library unless an upgrade needs preparation.

`pipeline/steps.ts` holds the step mutations, and `jobs/results.ts`
applies each job's result to its entity. For an import, it records file
versions and Unit outcomes before `steps.finish` runs.

**Preparation runs outside the run.** `steps.finish` calls
`preparation.decide` (`pipeline/preparation.ts`), which compares the file
with the library's playback profile. If the file doesn't direct-play, it
starts a Rendition and enqueues a `prepare` job: the worker remuxes,
re-encodes audio, converts subtitles or transcodes video with ffmpeg
(`apps/worker/src/media/`), verifies the output with ffprobe, and the new
file replaces the old Primary once it is in place and probed. If preparation
fails, the original stays playable.

**Rungs** (`pipeline/ladder.ts`). Once a file is a Unit's primary and no
preparation of its Units is pending, `syncRungs` queues a `rung` job for
each height the profile ticks up to the primary's own, skipping the
primary's own height when its video already plays as a Rung; a preparation
that finds nothing to change or fails syncs its Units' primaries once it ends.
A missing primary keeps its made Rungs but cancels its pending ones, and
syncs them when it is found again. The worker writes each Rung under
`/data/ladder`, outside `library/`, and the backend records it
as a `rung` file version per Unit of the primary. A pending Rung never
makes its Unit read "preparing". Ticking a Rung on a profile queues it for
every primary, a page at a time; unticking cancels its pending jobs and
deletes its files. An upgrade's primary releases the old primary's Rungs
once it is in place and probed, and a Rung of a multi-episode file goes when its last
Unit lets go. A Rung missing from disk is dropped and queued again, as is
every Rung recorded before a file check that finds its ladder folder
missing, empty, gone or without most of its files. None of that raises an Issue. A failed Rung raises
the preparation Issue while the primary keeps playing.

**Intros and credits** (`pipeline/markers.ts`). A file that becomes a
Primary through an import, a preparation or the scan queues one `markers`
job for its season, or for its film. So does a missing Primary that comes
back without markers. A move or rename keeps the markers. The worker reads
each file's chapters with ffprobe. For a series, it then searches the sound
for intros and credits separately. If the chapters of any file in the season
name no intro, it fingerprints the start of every file with ffmpeg and looks
for a stretch the episodes share; if any name no credits, it does the same
with the end. A file's own chapters win over a shared stretch. It keeps the
fingerprints in `/data/fingerprints` and deletes those unused for 90 days.
The backend stores each file's result in `files.markers`, with
`chapters` or `fingerprint` as the source. Finding nothing clears the
file's markers, and the Player offers no skip. A file the worker can't read
keeps the markers it had, as does every file when the job fails, which
raises no Issue. Unless its chapters already gave it both markers, such a
file is flagged, and the next check for missing files that finds it on disk
queues its season again, behind new files. The season's next new Primary
queues a job too.

The library already on disk at an upgrade is checked once. A data migration
records every season and film with a Primary in `uncheckedSeasons`. The
5-minute cron takes up to 50 of them at a time and queues a `markers` job for
each that has none, behind the jobs of new files. `markers` jobs run one at a
time in a class of their own, so they take no slot from downloads, imports or
preparations. Cut off midway, the check carries on: the migration resumes at
its last finished batch, and the seasons still to queue and the queued jobs
are rows in the database. A job the worker was running when it stopped goes
back to the queue and reuses the fingerprints already made. If it runs out of
attempts, it fails, and the check for missing files queues its season again,
as above.

**[Quality upgrades](README.md#major-features)** (`pipeline/upgrades.ts`).
A Grab counts as an upgrade if any Unit it covers already plays. For an
automatic pick, the candidate must improve each such Unit and cover all
Units that share its current file. You can override that rejection by
picking the release by hand.

A held upgrade stays `staged` while the old Primary plays.
`steps.startImport` sets `holdUnlessFits` for upgrades. A file that needs
preparation waits under `staging/held/<jobId>/`.
On promotion, `retireOldVersions` marks retained versions as `alternate`.

**Cancel and delete.** omnarr stops a run only through `cancelGrab`
(`pipeline/grabs.ts`), whether the user cancelled, unmonitored all its Units or
deleted the Work (`library/deleteWork.ts`). It ends the run wherever it waits
and cleans up the client item and staging. A completed private torrent stays
in the client until it reaches its seed goal. Deleting an active download in
its client also cancels the run.

### Jobs and failures

The job queue is in `packages/backend/convex/jobs/queue.ts`. A claim takes
the queued jobs of a class in priority order and leases them with an epoch;
any call with a stale epoch is refused, so a worker that lost its lease
can't complete a job twice. On lease expiry, supervision cancels a job
with a pending cancellation, fails an exhausted job with `leaseExpired`,
and requeues the rest. A minute without a worker raises `workerOffline`
unless a `protocolMismatch` Issue is open.

Every failure has a code in `packages/contracts/src/failures.ts` with its
class, its retry policy and the fix actions the user is offered. Transient
failures back off and retry up to the class's attempt limit. A bad release
(missing articles, a failed repair, a stalled torrent, the wrong content)
ends the run and puts the release on the blocklist. For monitored Units,
`pipeline/grabs.ts` tries the next-best release unless the user picked the
release or the Grab was an upgrade. Neither kind gets a replacement or
counts toward the limit. The automatic path raises an Issue at three
counted failed Grabs since import (including failures other than bad
releases), or when the next-best search runs out of candidates.

A run whose own step fails backs off and restarts from that step up to
three times. A different release starts a new Grab and run. See
`DEFAULT_LIMITS` in `failures.ts` for attempts, concurrency and timeouts.

## Existing media and metadata

**Metadata** (`packages/backend/convex/metadata/`). The hourly tick queues
Works due for sync (`nextSyncAt`). A pool limits concurrent requests to
TMDB as the backend refreshes each Work and reconciles its Units. Numbering
data from TheXEM and Anime-Lists (`mapping/`) is projected into
`unitMappings`. Sonarr's scene mappings become title aliases, with the
seasons those titles stand for. A release numbered differently from TMDB
still matches the right episode through them.

**The scan** (`packages/backend/convex/scan/`, `apps/worker/src/scan/`)
walks the library folders for files omnarr doesn't know, matches them to
Works and Units, and lets the user review and import them. On import,
omnarr moves a file to the library naming scheme if it doesn't recognise
the name, you matched it by hand, it uses absolute numbering or it sits
outside the Work's established folder. Other files keep their names and paths.

## Where things are

```text
apps/android           the Android TV and Fire TV app
apps/web               Nuxt + Nuxt UI: pages, components, lib/ and its tests
apps/worker            the worker, the setup container and the stream server
packages/backend       convex/ (schema, functions, migrations, seeds) and test/
packages/contracts     Zod: DTOs, job payloads and results, states, failures, protocol
packages/parser        the release-title parser and its golden corpus
packages/scoring       matching, profile evaluation, ranking, upgrades
scripts/               codegen, checks, licence notices, the smoke test
e2e/                   the end-to-end scenarios, their compose overrides and fakes
docs/install.md        installing, upgrading and backing up
```
