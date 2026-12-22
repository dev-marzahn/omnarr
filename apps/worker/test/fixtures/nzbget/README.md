# NZBGet fixtures

`version.json` and `listgroups-fetching.json` are reference recordings only. The adapter tests and fake NZBGet (`test/fakes/nzbget.ts`) read the other JSON-RPC fixtures through `load.ts`. The tests identify queue and history entries by the `omnarr` post-processing parameter (`grab-<case>`).

## Recorded

`history.json`, `listgroups-fetching.json` and `listgroups-halfway.json` are verbatim responses of a real NZBGet 26.3 (`nzbgetcom/nzbget:latest`, 2026-11-17), recorded as follows:

- NZBGet's only news server was a throwaway NNTP server on the host that served yEnc articles from local files and answered `430` for articles left out on purpose. An HTTP server on the host served the NZBs.
- Each case was added by URL: `append("", <NZB URL>, <category>, 0, false, false, "", 0, "FORCE", [{ "omnarr": "grab-<case>" }])`.
- `listgroups` was read while each article of one NZB was held back for 60 s (`grab-slow`) and another NZB URL was held back for 60 s (`grab-slownzb`): after 8 s (`listgroups-fetching.json`: `grab-slow` `DOWNLOADING` with nothing in yet, `grab-slownzb` a `URL` entry in `FETCHING`) and after 78 s (`listgroups-halfway.json`: `grab-slow` with 2 of 4 articles in, `grab-slownzb` fetched and `QUEUED`). `history(false)` was read at the same time; every other case had finished by then.

| Tag                                               | What NZBGet got                                                                 | Status                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------- |
| `grab-ok`                                         | one `.mkv`, all articles                                                        | `SUCCESS/HEALTH`              |
| `grab-unpackok`                                   | a `.7z` holding an `.mkv`                                                       | `SUCCESS/UNPACK`              |
| `grab-missing`                                    | every article missing                                                           | `FAILURE/HEALTH`              |
| `grab-partmissing`                                | one of four articles missing, no par files                                      | `FAILURE/HEALTH`              |
| `grab-parfail`                                    | an `.mkv` damaged beyond its 2 recovery blocks, plus `.par2` and `.vol0+2.par2` | `FAILURE/PAR`                 |
| `grab-password`                                   | a `.7z` with an encrypted header (`7z -mhe=on -p…`)                             | `WARNING/PASSWORD`            |
| `grab-broken`                                     | a `.7z` with 32 bytes overwritten                                               | `FAILURE/UNPACK`              |
| `grab-doesnotexist`, `grab-paused`, `grab-queued` | an NZB URL that answered 404                                                    | `FAILURE/FETCH` (`Kind: URL`) |

The `URL` fields hold the recorder's local addresses. The adapter adds every NZB as uploaded content, so its entries have no URL.

`version.json`, `loadconfig.json`, `testserver.json`, `history-bad.json` and `listgroups-uploaded.json` are verbatim responses of `nzbgetcom/nzbget:v26.3` (2026-11-18), reformatted only, recorded as follows:

- The recorder ran the container with `PUID=1000`, `PGID=1000` and a host directory mounted at `/config`. Its `nzbget.conf` held only the control keys setup writes. The news servers were the repo's NNTP fake (`e2e/fakes/nntp/server.ts`) on the host, once with AUTHINFO (`u`/`p`) and once without, the second behind a proxy that held back each article request of the `slow` and `uploaded` NZBs (built with `e2e/fakes/usenet/release.ts`).
- `version.json` and `loadconfig.json` were read right after that first start. `loadconfig.json`'s `ControlPassword` is replaced with `fixture-control-password`.
- `testserver.json` holds three calls of `testserver(host, port, username, password, false, "", 15, 2)`: `ok` with the right login on the AUTHINFO fake, `authRejected` with a wrong password on it, `unreachable` with a port on the host where nothing listened. `host.docker.internal` is the recorder's host name.
- Every NZB was added as uploaded content, the way the worker adds it: `append("<name>.nzb", base64(content), <category>, 0, false, false, "", 0, "FORCE", [{ "omnarr": "grab-<case>" }])`. `listgroups-uploaded.json` was read 4.5 s after adding `grab-uploaded`, with 1 of its 5 articles in. `history-bad.json` is `history(false)` after the three cases below; the `DestDir` fields hold the recorder's paths.

| Tag            | What NZBGet got                                                                             | Status                                                |
| -------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `grab-bad`     | a well-formed NZB with no `<file>` (log: `Error parsing nzb-file …: file has no content`)   | `FAILURE/SCAN` (`DeleteStatus SCAN`)                  |
| `grab-badxml`  | content that isn't XML (log: `Start tag expected, '<' not found`)                           | `FAILURE/SCAN` (`DeleteStatus SCAN`)                  |
| `grab-markbad` | a good NZB that downloaded (`SUCCESS/HEALTH`), then `editqueue("HistoryMarkBad", "", [id])` | `FAILURE/BAD` (`MarkStatus BAD`, `DeleteStatus NONE`) |

## Derived by hand

`history-derived.json` models these cases on recorded history entries. It includes fields such as `MarkStatus` and `SuccessArticles` that the adapter ignores.

| Tag                  | Status                                                                | Why it is there                                                       |
| -------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `grab-repaired`      | `SUCCESS/ALL`, `Health` 950, `FailedArticles` 2, `ParStatus SUCCESS`  | par repaired the missing articles: not a failure                      |
| `grab-space`         | `WARNING/SPACE`, `UnpackStatus SPACE`, also repaired missing articles | `diskFull` wins over everything                                       |
| `grab-damaged`       | `WARNING/DAMAGED`, `Health` 925, `FailedArticles` 3, no par           | missing articles without `FAILURE/HEALTH`                             |
| `grab-parmissing`    | `FAILURE/PAR` with `Health` 850, `FailedArticles` 6                   | missing articles win over the par failure they caused                 |
| `grab-deletedhealth` | `DELETED/HEALTH`, `DeleteStatus HEALTH`                               | missing articles, though NZBGet 26.3 never sends this status          |
| `grab-parked`        | `DELETED/MANUAL`                                                      | what `GroupParkDelete` leaves (seen on the real NZBGet, not recorded) |

The queue stages other than `QUEUED`, `DOWNLOADING` and `FETCHING` (`PAUSED` and the post-processing ones) are made in the tests by changing `Status` on a recorded entry.

## Seen on the real NZBGet, relied on by the adapter

- `PPParameters` are read as one struct member per parameter: `[{ "omnarr": "<tag>" }]` stores `omnarr=<tag>`, while `[{ "Name": "omnarr", "Value": "<tag>" }]` stores two parameters, `Name=omnarr` and `Value=<tag>`.
- With `HealthCheck=delete`, a download whose `Health` falls below its `CriticalHealth` is deleted and recorded as `FAILURE/HEALTH` with `DeleteStatus HEALTH`. When `CriticalHealth` is 1000, as for an NZB without par files, NZBGet deletes the download only below 850.
- With `DupeCheck=yes` and without `DupeMode FORCE`, adding an NZB whose name is already in the history puts it straight into the history as `DELETED/COPY`.
- `append` returns the new `NZBID`; a URL entry keeps that ID once its NZB is fetched.
- `editqueue` returns `false` for an ID it doesn't hold, and a JSON-RPC error (`Invalid action`) for an unknown command. An unknown method is the error `Invalid procedure`.
- Wrong credentials answer HTTP 401.
- `HistoryFinalDelete` removes the record. NZBGet deletes the download's folder with it only when `DeleteStatus` isn't `NONE`, `ParStatus` is `FAILURE`, or `UnpackStatus` is `FAILURE` or `PASSWORD`; the files of any other download stay. `GroupParkDelete` keeps the files and leaves a `DELETED/MANUAL` record.
- `testserver`'s parameters are `(host, port, username, password, encryption, cipher, timeout, certVerificationLevel)`, as [NZBGet's API docs](https://github.com/nzbgetcom/nzbget/tree/develop/docs/api) give them. It returns a string, never an error: `""` on success (also with no credentials on a server that needs none), otherwise NZBGet's message. Seen besides the recorded ones: `Could not resolve hostname <host>: Error -2 - Name does not resolve`, `Connection to <host> failed: Error 110 - Operation timed out` (after the timeout), and `Unknown error` for encryption on against a plain-text server.
- An uploaded NZB that NZBGet can't use is not refused: `append` returns a new `NZBID` and the item goes straight to the history as `FAILURE/SCAN` (`DeleteStatus SCAN`). `FAILURE/BAD` is `MarkStatus BAD`: the user (or a script) marked the item bad, for example with `HistoryMarkBad`. Marking kept the downloaded files.
- An uploaded NZB is an ordinary `NZB` item with `URL` `""` and `NZBFilename` the name given to `append`. NZBGet adds a `*Unpack:` parameter next to `omnarr` in `Parameters`.
- From a file holding only the control keys, NZBGet 26.3 starts and answers JSON-RPC. It logs `[ERROR] Could not read configuration templates` and `[ERROR] No servers are configured`, and the WebUI answers HTTP 503 (`WebDir` is empty). The entrypoint leaves an existing `nzbget.conf` alone (it copies the image's default one, `/app/nzbget/share/nzbget/nzbget.conf`, only when the file is absent) and runs NZBGet as uid 1000.
- `loadconfig` returns only the options in the file: 6 for that file. `config` returns every option with the value in use (121): the built-in defaults include `MainDir=/config/downloads` (the home directory of the image's user), `DestDir=/config/downloads/dst`, `InterDir=` (empty), `CertStore=` (empty), `CertCheck=no`, `KeepHistory=7`, `DupeCheck=yes`, `HealthCheck=none`, `Unpack=no`, `ContinuePartial=no`, `WebDir=` and `ConfigTemplate=` (empty). The image's default `nzbget.conf` sets `CertStore=${AppDir}/cacert.pem` (`/app/nzbget/cacert.pem`, `AppDir=/app/nzbget`) and `CertCheck=yes`; `/etc/ssl/certs/ca-certificates.crt` is also in the image. After `CertStore` was saved and reloaded, NZBGet still warned `'CertCheck' is disabled`, so `CertStore` alone doesn't turn certificate checks on.
- The default `nzbget.conf`'s comment on `KeepHistory` (days) says `Value "0" disables history. Duplicate check will not work.` It also says that expired items are hidden (with `DupeCheck`) or removed (without), and that the files of a failed item are deleted then.
- `saveconfig` writes exactly the options it gets, in their order, and returns `true`. Saving the full `loadconfig` list plus three changed or added options wrote all of them. Saving that list without `KeepHistory`, `MainDir` and the `Category2.*` options removed them from the file, and after `reload` `config` showed `KeepHistory=7` and no `Category2`.
- `reload` returns `true` and restarts NZBGet in the same container. The old instance kept answering for 50–200 ms after `reload` returned, then the port refused connections, and the new one answered 340–730 ms after the call (`status`'s `UpTimeSec` starts again at 0). So a `version` answer right after `reload` doesn't show the new config is applied.
- The queue and the history survive `reload`; a running download continues with the same `NZBID` and `Parameters`. The article in flight is cancelled and fetched again. With `ContinuePartial=no` (the built-in default) the file's finished articles are lost too: 3 of 10 were in, and the download started again at article 1 (`SuccessArticles` 0). With `ContinuePartial=yes` it went on at article 4 with 3 of 10 kept.
- After `saveconfig` with a few options and `reload`, options left out fell back to their defaults (`MainDir` and `DestDir` did), so `saveconfig` replaces the whole configuration. That is why `converge` (`src/clients/nzbget.ts`), which both `applyConfig` and `enforceLimits` run, passes the full `loadconfig` list to `mergeOwnedOptions` (`src/clients/nzbgetConfig.ts`) before saving changes.

### A news server switched off or unreachable

Checked on NZBGet 26.3 with throwaway NNTP servers. omnarr switches a server off (`ServerN.Active=no`) while it is at its monthly limit.

- **The lowest configured level is never skipped.** While every server on it is off, no download starts on a higher level: one whose articles a level 1 server had was still `QUEUED` after 12 s, with the level 1 server at `Optional=yes` or `no`. `status` showed `ServerStandBy` true, with no pause and no quota reached. A higher level whose servers are all off is skipped: with level 0 active and level 1 off, level 2 filled the articles level 0 lacked.
- **omnarr closes the gap for that reason.** While a server is off, `mergeOwnedOptions` numbers the levels of the servers left from 0 up, and servers that share a level still do. The waiting download above finished once the level 1 server ran at level 0. With every server off, downloads stay `QUEUED`.
- **An unreachable server at level 0 fails a download only if it is optional.** With `Optional=yes`, NZBGet passes over it, and an article that no higher level has counts as missing: with no other server, the download was `FAILURE/HEALTH` after 0.2–0.3 s. With `Optional=no`, NZBGet keeps trying the server and the download waits, even when a level 1 server has the articles. So omnarr writes `Optional=no` for a backup server it runs at level 0, and a short outage doesn't fail the queue.

### Traffic per server

- **`servervolumes` keeps each server's traffic across `reload`**, also with the server at `Active=no`, and under its new `ServerID` when the server moves to another number.
- **NZBGet matches the traffic to a server by its settings.** A server whose `Name`, `Host`, `Port` and `Username` are all unchanged keeps its traffic. Any other server takes the traffic of an unmatched server on the same `Host`; if there are several, `Name` decides, then `Username`, then `Port`. Case is ignored. A server that had 678,056 bytes kept them after its `Username` or the capitals of its `Host` changed, and read 0 after it moved to another host.
- **A reused `Name` can hand traffic to the wrong server.** Of two accounts on one host, the first had 678,056 bytes and the second 0. With the first removed and the second given its `Name`, the second read 678,056. So a server omnarr keeps also keeps the `Name` it has in NZBGet's config, and a new one gets a name none of those has.
- **Right after a restart, `servervolumes` can answer 0 for every server**, for a few milliseconds: 18 of about 5,700 answers over 85 restarts did. NZBGet starts to answer calls before it has loaded the traffic. omnarr reads it only once `UpTimeSec` is at least 3, so a server at its limit isn't switched back on by a false 0.
