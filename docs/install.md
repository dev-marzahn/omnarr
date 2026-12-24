# Installing omnarr

**Your install's state lives in Docker volumes, not in the install folder.** The folder holds only the compose files, `.env`, `vpn/`, `definitions/`, `backups/` and, by default, `data/`. Copying the folder doesn't back up your library, your accounts or the clients' settings. See [Backups](#backups) for what to copy and how.

## Requirements

- Docker Engine and Docker Compose 2.24 or later.
- For the VPN layout: `/dev/net/tun` on the host.
- Keep staging, originals, ladder and both libraries on one filesystem under `OMNARR_DATA_DIR`. Put downloads there too to avoid copying files on import.

## First start

1. Download `compose.yml` and `compose.vpn.yml` from the [latest release](https://github.com/dev-marzahn/omnarr/releases/latest) into an empty folder. They pull the `ghcr.io/dev-marzahn/omnarr-*` images of the newest 100.x release.
2. Run `docker compose up -d`. No `.env` is needed. The `setup` container runs first on every `up`, generates the secrets it needs once, creates the media tree, and exits.
3. Get the setup password: `docker compose logs setup` shows it once, in the line `[setup] Setup password (needed once, to create the admin account): …`. If the logs are gone, `docker compose run --rm setup show-setup-password` prints it again. To choose it yourself, set `OMNARR_SETUP_PASSWORD` in `.env` before the first start.
4. Open `http://<this host>:3000`. First run asks for the setup password, creates the admin account, and walks you through the addresses, the indexer, the Usenet provider, torrents, your platforms, the metadata key and your existing media. The setup password stops working once the admin exists.

## Configuration

Every setting is optional. Save the release's `env.example` in the install folder as `.env`, uncomment what you change, then run `docker compose up -d`. An empty value counts as unset.

| Variable | Default | What it does |
| --- | --- | --- |
| `OMNARR_WEB_URL`, `OMNARR_CONVEX_URL`, `OMNARR_CONVEX_SITE_URL` | unset | The public URLs, behind your HTTPS proxy. Set all three or none. |
| `OMNARR_WEB_PORT`, `OMNARR_CONVEX_PORT`, `OMNARR_CONVEX_SITE_PORT`, `OMNARR_STREAM_PORT` | 3000, 3210, 3211, 3212 | The published ports. |
| `OMNARR_STREAM_URL` | unset | The stream service as browsers reach it, for the web Player, with the scheme of `OMNARR_WEB_URL`. Unset without a web URL, the browser uses its own address on the stream port; unset with one, the web Player isn't set up. |
| `OMNARR_BIND_ADDRESS` | `0.0.0.0` | Where the web, Convex and stream ports listen; `127.0.0.1` behind a proxy on the same host. |
| `OMNARR_PEER_PORT` | 6881 | qBittorrent's peer port (direct layout). |
| `OMNARR_SETUP_PASSWORD` | unset: generated | The setup password first run asks for. |
| `OMNARR_DATA_DIR` | `./data` | The media folder: a host path, absolute or relative to the install folder, never a Docker volume name. |
| `PUID`, `PGID` | 1000, 1000 | The user and group the worker, stream service and clients run as. `setup` assigns them ownership of the standard subdirectories it manages under `OMNARR_DATA_DIR`. |
| `OMNARR_TAG` | unset: the newest 100.x release you pulled | The omnarr images to run: the exact version of a release, `X.Y.Z`, to [stay on it](#staying-on-an-exact-version), or `canary` or `nightly` to [try one](#trying-a-canary-or-nightly). |
| `OMNARR_UPDATE_CHECK` | `on` | The daily release check. |
| `TMDB_API_TOKEN` | unset: built-in | Your own TMDB Read Access Token. |
| `COMPOSE_FILE` | unset | `compose.yml:compose.vpn.yml` for the VPN layout. |
| `OMNARR_DEFINITIONS_URL` | `https://indexers.prowlarr.com/master` | Where the worker downloads Prowlarr's site definitions (`<url>/12/package.zip`). Another server with the same layout works too. |
| `CONVEX_RELEASE_SNAPSHOT` | unset | Restore and downgrade only. |

**A configuration error** keeps the backend from starting, and the web app and the worker wait for it. `docker compose logs backend` names the variable and the rule, for example `[omnarr] pre-push failed: OMNARR_CONVEX_URL is not an http(s) URL without a path`. An `OMNARR_CONVEX_URL` or `OMNARR_CONVEX_SITE_URL` that isn't `http(s)` is refused by the Convex backend itself, whose line reads `Origin url should start with https:// or http://`. Fix `.env` and run `docker compose up -d`.

**Existing media** goes under `library/series` (series and anime) and `library/movies` in the media folder, readable and writable by `PUID:PGID`. `setup` gives only the tree's folders that owner, never your files. If a storage area isn't writable or the folders that must share a filesystem span devices, check the [storage Issue](../ARCHITECTURE.md#worker-appsworker). Use `ls -ldn` on the affected folder to see its owner.

**Weak hardware.** The backend allows each query or mutation 5 seconds instead of Convex's default of 1 second. If queries or mutations still time out on a NAS or a busy host, raise `DATABASE_UDF_USER_TIMEOUT_SECONDS` in `compose.yml`.

**Site definitions.** Settings › Indexers › Add indexer › Site › Other site lists the sites of Prowlarr's definitions, which the worker downloads at its first start, after an upgrade and once a day; System › Site definitions shows the last download and has "Check for definition updates". omnarr ships no definition file. It runs public sites and [private trackers](#private-trackers) whose definition uses only features it supports. The others are listed with the reason it can't run them: for example the site needs FlareSolverr, its login has a captcha, its definition makes an exception for an invalid HTTPS certificate, or Prowlarr runs it with its own code. **Your own definitions** go in the `definitions` folder of the install, as Cardigann `.yml` files; a file with the `id` of one of Prowlarr's replaces it, unless omnarr can run the stored one and not yours. `setup` creates the folder, empty and owned by `PUID:PGID`, and leaves its files alone. The worker reads the folder after each successful definitions download.

**The VPN layout.** Choose a VPN in Settings › Downloads, add `COMPOSE_FILE=compose.yml:compose.vpn.yml` to `.env`, and run `docker compose up -d`. Gluetun reads its settings from `vpn/`, which the worker writes: a later VPN change in Settings › Downloads restarts gluetun inside its container within a few seconds, and needs no command. To recreate gluetun, recreate qBittorrent with it, or qBittorrent keeps a dead network:

```sh
docker compose up -d --force-recreate gluetun qbittorrent
```

### Private trackers

Add a private or semi-private tracker from the [site definitions](#configuration) list. Search for the tracker, pick it and one of its links, and enter your login. omnarr saves the tracker only after it has signed in and read the latest releases.

**Logins.** The tracker's definition decides what you enter: a username and password, an API key or passkey, or a cookie.

**Changing a stored login.** Choose **Edit** on the tracker's row in Settings › Indexers. A stored login field shows "Stored", never its value. Choose **Replace** next to it and enter the new value, or **Keep stored** to undo that. A field you leave alone, or replace with nothing, keeps its stored value. When you save a new link, login or other setting from the tracker's definition, omnarr signs in anew and saves the change only if it can read the latest releases. **Test connection** tests the stored login, so it is off while you have such a change unsaved.

**Getting a cookie.** The form shows the steps under the cookie field when you add the tracker or choose **Replace**; with your own definition, only if an `info_cookie` setting directly follows the cookie field. Follow them on a computer, because phone browsers don't show the cookie. Sign in at the link you picked in omnarr, because omnarr sends the cookie only to that link's host. If the tracker also asks for a User-Agent, enter the one of the browser the cookie comes from. If omnarr is open in that browser, **Use this browser's**, where the form shows it, fills it in.

**When the tracker signs omnarr out,** omnarr signs in again and repeats the request once. A cookie can't be renewed that way: once the tracker ends its session, copy a new one.

**When the tracker rejects the login,** the form says so under **Test connection**, or above **Save** if saving failed, with what to check and the site's own message if it sent one. A failed save leaves the stored login unchanged. If the tracker rejects a stored login, you see the same at the top of the form when you open **Edit**. The tracker's row in Settings › Indexers says "Login rejected" while the tracker is enabled, also with the site's message if there is one.

While the tracker rejects the stored login and omnarr has no open session there, searches and new downloads from it fail without sending the login again. omnarr tries the login again at the tracker's next RSS check, when you test the connection, when you change the login, and at the first search or download after the worker restarts.

**2FA codes.** If a tracker asks for a 2FA code next to the password, the code you enter works for one session. Enter a new one after the worker restarts or the session expires, and whenever you change the link or another of the tracker's settings. **Test connection** sends the stored code again if omnarr last signed in more than 5 minutes ago. The tracker can reject the used code, and its row then says "Login rejected", but searches keep working while the session lasts. To test the connection then, enter a new code and save. If you turn 2FA off at the tracker, remove the tracker from omnarr and add it again, because you can't empty a stored field.

**Where the login is stored.** The login is in the Convex data in plain text, so a [backup](#backups) of that volume and every export in `./backups` hold it. The session is only in the worker's memory: after a restart, the worker signs in again.

## Remote access

omnarr supports a public URL only behind your own HTTPS reverse proxy. The platform doesn't obtain certificates.

1. Set all three platform URLs and `OMNARR_STREAM_URL`, all `https`. An https page can't open `ws://` or call `http://`. With a web URL set and no stream URL, everything works except the web Player, which says it isn't set up.
2. Forward WebSocket upgrades (`Upgrade`, `Connection`) on the Convex URL, with no idle timeout under 60 seconds.
3. Pass the `Authorization`, `Better-Auth-Cookie` and `Set-Better-Auth-Cookie` headers unchanged, and don't add your own CORS headers on the auth URL.
4. With the proxy on the same host, set `OMNARR_BIND_ADDRESS=127.0.0.1`, so the bare ports aren't on your LAN. With a web URL set, sign-in works only at that URL.
5. Get the setup password before the first sign-in (see [First start](#first-start)).
6. The web Player plays from the stream service. Give it its own proxy route to the stream port, pass the `Range` header through, and don't buffer or cache its answers. Allow it a read timeout of 30 minutes: the first request for a subtitle inside a large file waits while the service extracts it, which can take minutes, and a shorter timeout, such as nginx's default of 60 seconds, ends it with a 504.

**The stream service** serves a library file or one of its smaller versions for slow connections and old devices, or a subtitle as WebVTT, only for a signed link the backend hands a signed-in viewer. A link lasts 6 hours and reaches nothing outside `library/` and `ladder/` in the media folder. The service mounts the media folder read-only, runs as `PUID:PGID`, and holds only its signing key, which `setup` creates on the first `up` that has it.

Without a web URL, omnarr accepts sign-in from any address on the web port, which is right for a LAN.

### Coolify and other compose front ends

For a deployment from Git, use the `main` branch of `https://github.com/dev-marzahn/omnarr`. Its compose files run the newest 100.x release, not the code on `main`. In Coolify, use version 4.4 or later, which pulls the newest images at every deployment. Set any other front end to pull the images when it redeploys: without a pull, it keeps running the ones it has.

**If your Coolify resource follows the `release` branch,** switch it to `main`: that branch gets no more updates and will be deleted. Change **Branch** under **Git Source** to `main`, save, and [upgrade](#upgrades).

Choose `/compose.yml` for direct connections or `/compose.vpn.merged.yml` for the VPN layout in a single file. Set [the variables](#configuration) on the resource. Use an absolute path for `OMNARR_DATA_DIR` and check each `/data` mount before starting.

Let `setup` finish before starting the other services. An exit code of zero means success. Keep VPN settings in omnarr: variables copied from `vpn/gluetun.env` into the resource can outlive a provider change. Check the deployed volume names and bind paths before backing up.

## Upgrades

1. Read the [release notes](https://github.com/dev-marzahn/omnarr/releases) of every release since yours. If your install includes Jellyfin, also read [Upgrading from a release that included Jellyfin](#upgrading-from-a-release-that-included-jellyfin).
2. Replace `compose.yml` and `compose.vpn.yml`, or `compose.vpn.merged.yml` if you use that file, with the [latest release's](https://github.com/dev-marzahn/omnarr/releases/latest) in two cases: the notes ask for it, or `grep OMNARR_TAG compose.yml` finds nothing (search `compose.vpn.merged.yml` if you use that one). Files without `OMNARR_TAG`, such as those of 100.0.2, always run the one release they name. Keep `.env`.
3. Run `docker compose pull && docker compose up -d --remove-orphans`.

For a [deployment from Git](#coolify-and-other-compose-front-ends), redeploy instead of steps 2 and 3. If `OMNARR_TAG` is set to an exact version, change or remove it first, as [Staying on an exact version](#staying-on-an-exact-version) describes.

The web app is unreachable until the backend has applied the release, because Compose starts the web container only then. If the web container is up while the backend isn't, for example while the backend restarts, opening omnarr shows "Connecting to omnarr…" and, after 10 seconds, "Can't reach omnarr" with **Try again** (and **Change server** in the TV app). The page opens by itself once the backend answers.

Any 100.x release upgrades to the latest. The compose files pin NZBGet, qBittorrent and gluetun to the versions omnarr is tested with: you may pin others, at your own risk. A downgrade is a [restore](#backups) of the backup taken before the upgrade, running [the version it was made with](#running-the-version-of-a-backup).

**Intros and credits.** After an upgrade, the worker reads the series and films already in your library once, in the background, to find their intros and credits. There is nothing to start, and later upgrades don't repeat it. Expect extra processor and disk activity for a while: an estimated 90 seconds of worker time per 100 episodes on an Apple M4 Max, longer on a slower server. omnarr queues at most 50 seasons and films every 5 minutes, about 600 an hour, so 3,000 films take about 5 hours. That puts little load on the server, because the worker reads only a film's chapters. New files go first, and you can use omnarr meanwhile. The Player's skip buttons appear season by season. If you restart omnarr, the check carries on. If a share was offline, omnarr queues its files again once it sees them; it looks every 6 hours.

### Staying on an exact version

Set `OMNARR_TAG` in `.env` to the version that System shows, for example `OMNARR_TAG=100.0.2`, and run `docker compose up -d`. For a deployment from Git, set it on the resource and redeploy. While it is set, `docker compose pull` or a redeploy doesn't update omnarr.

To update, set `OMNARR_TAG` to a higher version, or remove it to run the newest release, and follow [Upgrades](#upgrades). Don't set a version lower than the one you run: a downgrade needs a [restore](#backups).

### Trying a canary or nightly

A canary has the latest changes, before the end-to-end tests have run on them. A nightly is built overnight if there are changes, and only published if those tests pass. These steps are for an install folder, not for a deployment from Git.

1. [Back up](#backups) the install and keep that copy. You need it to go back. The exports in `./backups` don't replace it, because omnarr keeps only the newest three.
2. Replace `compose.yml` and `compose.vpn.yml`, or `compose.vpn.merged.yml` if you use that file, with the ones from the [canary](https://github.com/dev-marzahn/omnarr/releases/tag/canary) or [nightly](https://github.com/dev-marzahn/omnarr/releases/tag/nightly) release. Keep `.env`.
3. Set `OMNARR_TAG=canary` or `OMNARR_TAG=nightly` in `.env`. Without it, these files run the newest 100.x release.
4. Run `docker compose pull && docker compose up -d --remove-orphans`.

**To update,** repeat steps 2 and 4. The release check doesn't work on a canary or nightly: System says "Up to date" even when a newer build or stable release is out. Watch the [releases page](https://github.com/dev-marzahn/omnarr/releases) instead.

**To go back to older code,** restore the backup you made before you switched. Changing `OMNARR_TAG` alone isn't enough: the backend refuses to start if your data has a migration the older code lacks. You usually go back when you switch to the latest stable release, or from canary to nightly, because a nightly is usually built from an earlier commit than the latest canary. To restore on the same host:

1. Check that your copy of the install folder has `volume-backups/` with a `.tgz` file for each volume. The next steps delete everything omnarr has stored since that backup, except the media.
2. Run `docker compose down` in the install folder.
3. List the install's volumes with `docker volume ls --filter 'name=^omnarr_'` and remove each one with `docker volume rm <name>`. The restore script stops without a message if one it needs to create still exists.
4. Put the compose files, `.env`, `vpn/`, `definitions/` and `volume-backups/` from your copy back in the install folder. Leave the media folder (`data/` by default) in place.
5. Set the version, as [Running the version of a backup](#running-the-version-of-a-backup) describes.
6. Run the script under "Restoring on a clean host" in [Backups](#backups).

**To move to a stable release or a nightly without a restore,** wait until it contains your build's commit. A higher version number isn't enough, because a release can be cut from a commit older than your canary.

1. Find your version on System, for example `100.0.2+70.bf58534`. The part after the last dot is the commit.
2. Open `https://github.com/dev-marzahn/omnarr/commit/<commit>`. Below the commit message, GitHub lists the tags that contain the commit. Continue only if the tag you want is there: the `vX.Y.Z` of the [latest release](https://github.com/dev-marzahn/omnarr/releases/latest), or `nightly`.
3. For the latest release, remove `OMNARR_TAG` from `.env`, replace the compose files with that release's, and run `docker compose pull && docker compose up -d --remove-orphans`. For a nightly, set `OMNARR_TAG=nightly` and repeat steps 2 and 4 of the switch above.

### Upgrading from a release that included Jellyfin

Keep `jellyfin-config` until you finish the import. Stop Jellyfin. In **Settings › Viewers › Watch state from Jellyfin**, map each Jellyfin user to a Viewer and run the import. The worker reads the database from that volume read-only. Check the resume positions and watched marks before pressing **Done with Jellyfin**. Follow the cleanup instructions there. Compose creates an empty volume for the read-only mount if you remove it.

## Backups

| What | Where | Back up | Why |
| --- | --- | --- | --- |
| Compose files and `.env` | the install folder | yes | The services and your settings. |
| Convex data | `omnarr_convex-data` | yes | The library, settings, accounts and the backend's credentials. |
| Backend secrets | `omnarr_backend-secrets` | yes, always with the Convex data | They encrypt Better Auth's keys, and hold the worker token, the stream signing key and the generated setup password. |
| Stream secret | `omnarr_stream-secrets` | no | `setup` copies the signing key there from the backend secrets on every `up`. |
| Client secrets | `omnarr_secrets` | yes | They must match the clients' config files. |
| NZBGet, qBittorrent config | `omnarr_nzbget-config`, `omnarr_qbittorrent-config` | yes | qBittorrent's resume data for seeding torrents. |
| Gluetun | `omnarr_gluetun-data`, `omnarr_gluetun-auth` | optional | The forwarded port and the server list. |
| VPN files | `./vpn` | yes | Written from omnarr, but needed until the worker's next pass. |
| Your definitions | `./definitions` | yes, if you added any | The downloaded ones are in the Convex data. |
| Jellyfin | `omnarr_jellyfin-config` | until you finish the watch-state import | Holds Jellyfin's watch state until you import it. `omnarr_jellyfin-cache` isn't needed. |
| Media | `OMNARR_DATA_DIR` | your choice | Large. The library can be downloaded again; kept originals can't. |
| Fingerprint cache | `fingerprints/` in the media folder (`/data/fingerprints`) | no | Sound fingerprints for finding intros and credits. The files in it are safe to delete: the worker makes the ones it needs again. If you delete the folder itself, run `docker compose up -d` so `setup` creates it again. |
| Exports | `./backups` | copy off the host, encrypted | They hold secrets in plain text. |

**Backing up.** Use Bash and `jq` in the install folder on the Docker host, while omnarr runs. The script stops the stack for a consistent copy. Use a fresh `volume-backups` directory each time. This saves the named volumes in the active layout, including the stream secret, and writes the running omnarr version and images to `volume-backups/images.txt`.

```bash
(
  set -eo pipefail
  umask 077
  mkdir volume-backups
  image=$(docker compose config --format json | jq -er '.services.worker.image')
  volumes=$(docker compose config --format json | jq -er '.volumes[].name')
  for s in backend worker web; do
    container=$(docker compose ps -aq "$s")
    version=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$container")
    id=$(docker inspect --format '{{.Image}}' "$container")
    digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$id" 2>/dev/null || echo "$id")
    echo "$s $version ghcr.io/dev-marzahn/omnarr-$s@${digest##*@}"
  done > volume-backups/images.txt
  docker compose stop
  for v in $volumes; do
    docker volume inspect "$v" >/dev/null
    docker run --rm --user 0:0 --entrypoint tar -v "$v:/v:ro" "$image" -C /v -czf - . > "volume-backups/$v.tgz"
    tar -tzf "volume-backups/$v.tgz" >/dev/null
  done
)
```

If `mkdir` fails because `volume-backups` exists, move that earlier backup elsewhere and run the script again. After any other error, delete the incomplete `volume-backups`, fix the cause and run the script again. The script can fail before or after it stops the stack: `docker compose ps` shows whether omnarr still runs, and `docker compose up -d` starts it if you don't retry at once.

After the script succeeds, copy the install folder and any external media you want to keep while stopped, as root, because only root can read `backups/` and only root and `PUID` the files in `vpn/`, then run `docker compose up -d`. Encrypt the copies.

**Restoring on a clean host.** Use a trusted backup, the same Compose project name and layout, and no existing volumes for that project. Restore the folder and media first, then [set the version of the backup](#running-the-version-of-a-backup). Run this in the install folder:

```bash
(
  set -eo pipefail
  image=$(docker compose config --format json | jq -er '.services.worker.image')
  volumes=$(docker compose config --format json | jq -er '.volumes[].name')
  existing=$(docker volume ls -q)
  for v in $volumes; do
    if grep -Fxq "$v" <<< "$existing"; then exit 1; fi
    tar -tzf "volume-backups/$v.tgz" >/dev/null
  done
  for v in $volumes; do
    docker volume create "$v"
    docker run --rm -i --user 0:0 --entrypoint tar -v "$v:/v" "$image" -C /v -xzf - < "volume-backups/$v.tgz"
  done
  docker compose up -d
)
```

**Restoring Convex from an export** in `./backups`, for a downgrade or a lost Convex volume:

1. Run `docker compose down`. Keep the original volumes and the matching backend secrets.
2. Find the version the export was made with in its filename, `<date>-<time>-<from>-to-<to>.zip`: it is `<from>`. Use the compose files of [that release](https://github.com/dev-marzahn/omnarr/releases), or for a canary or nightly the ones in the repository at its commit, and [set that version](#running-the-version-of-a-backup).
3. In the top-level `volumes` section of the active base compose file, give `convex-data` a `name:` set to an unused Docker volume name. Check with `docker volume ls`. If you replace the compose file later, set this name again in the new one before you start it. Without it, the backend uses the original volume.
4. Set `CONVEX_RELEASE_SNAPSHOT=/backups/<file>.zip` in `.env` with the export's filename. Run `docker compose up -d`, check the backend logs and your library, then remove the snapshot setting. If the restore fails, stop the stack before investigating. The original Convex volume stays intact.

Scan for files imported since the export. Startup reconciliation reports unmatched client items as `orphanClientItem` and leaves them in the client.

### Running the version of a backup

Without an exact version, the compose files run the newest 100.x release or, with `OMNARR_TAG=canary` or `nightly`, that channel's newest build. Before you start restored data, set the version it was made with. For a backup of the volumes, it is the second word of each line in `volume-backups/images.txt`. For an export, it is in the filename.

- **A release, `X.Y.Z`:** set `OMNARR_TAG=X.Y.Z` in `.env`, or on the resource for a deployment from Git, in place of any other `OMNARR_TAG`. Compose files without `OMNARR_TAG`, such as those of 100.0.2, already name their version.
- **A canary or nightly, `X.Y.Z+<number>.<commit>`:** it has no image tag of its own. In the compose files, replace the value of each omnarr `image:` with the image of that version: `backend` and `web` have their own, and `setup`, `worker` and `stream` use the worker's. Where you find the three images depends on `volume-backups/images.txt`, which describes the volume backup next to it, not an export:
  - If the second word of its lines is exactly the version you are restoring, use the images in it.
  - If it names another version, or there is no such file, open the canary or nightly run of that commit under [Actions](https://github.com/dev-marzahn/omnarr/actions). Its summary lists the three images. If a run's summary has no such list, sign in to GitHub and search the log of each of its `Build omnarr-<name>` jobs for `containerimage.digest`: the image is `ghcr.io/dev-marzahn/omnarr-<name>@<digest>`.

Check with `docker compose config --images`, which lists the images that `docker compose up` starts. Each omnarr image must name the release's version, or have the digest of the image you chose.

To update again later, remove `OMNARR_TAG`, or set it back to the channel, and follow [Upgrades](#upgrades) or the update steps of [the channel](#trying-a-canary-or-nightly).

## Forgotten password

On the host, in the install folder:

```sh
docker compose exec backend reset-admin-password
```

It asks for the new password twice and ends the admin's sessions without signing out other accounts. For scripts: `docker compose exec -T backend reset-admin-password --password-stdin`. Changing the password in the app (user menu › Password) also signs out your other sessions.

## TV app (Fire TV and Android TV)

Download `omnarr-tv-<version>.apk` from the [latest release](https://github.com/dev-marzahn/omnarr/releases/latest). Follow your TV's instructions for installing an APK from outside its app store.

**First launch:** enter your omnarr server address (for example `192.168.1.20:3000` on your LAN, or your HTTPS proxy URL). The app checks that the server answers as omnarr and remembers the address. If the server moves later, choose **Change server** on the connection error screen, or hold **Back** if it has no such button, to enter the new address.

## Outside calls

The backend calls TMDB (api.themoviedb.org, and image.tmdb.org for posters), thexem.info, raw.githubusercontent.com (Anime-Lists), services.sonarr.tv (Sonarr's scene mappings) and your indexers; once a day it checks GitHub for a new release, which `OMNARR_UPDATE_CHECK=off` turns off. The worker downloads Prowlarr's [site definitions](#configuration) from `OMNARR_DEFINITIONS_URL`, signs in to and searches your site-definition indexers, and fetches each grabbed NZB or torrent file from its indexer. NZBGet connects to your Usenet provider, and qBittorrent to trackers and peers. Gluetun connects to your VPN provider and refreshes its server lists daily. With its default settings, it also looks up its public IP address (ipinfo.io first), checks GitHub for its own updates, resolves names through Cloudflare and downloads a blocklist of malicious hosts. omnarr sends no instance identifier or telemetry, and `compose.yml` turns off the Convex backend's.

## Accepted risks

- Before the admin exists, someone who repeats wrong setup passwords can keep admin creation locked for 15 minutes at a time. Take the proxy route away until the admin exists.
- Without `OMNARR_WEB_URL`, a page served from another host on the web port could sign your browser into an account of its choosing. Setting the URL removes the risk.
- Exports in `./backups` hold your secrets in plain text. Keep copies encrypted.
- Codec patents (H.264, HEVC, AAC) aren't a copyright question. You are responsible for any patent licensing your jurisdiction requires.
