<p align="center">
  <img alt="" src="docs/img/readme/icon.svg" width="96" height="96">
</p>

<h1 align="center">omnarr</h1>

<p align="center">
  <a href="https://github.com/dev-marzahn/omnarr/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/dev-marzahn/omnarr/ci.yml?branch=main&label=CI"></a>
  <a href="https://github.com/dev-marzahn/omnarr/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/dev-marzahn/omnarr?sort=semver"></a>
  <a href="LICENSE"><img alt="Licence: GPL-3.0" src="https://img.shields.io/github/license/dev-marzahn/omnarr"></a>
</p>

<p align="center">
  One self-hosted app for series, movies and anime: it finds them, downloads them, prepares them to direct-play and plays them.
</p>

omnarr replaces Prowlarr, Sonarr, Radarr and Jellyfin, and the wiring between them and your download clients. It runs NZBGet and qBittorrent for you and configures them itself. When a download fails, it tells you why and what to do in one place.

## Major features

- **One library.** Series, movies and anime in one place. Add a title from TMDB, choose the seasons and episodes to follow, and see each episode's state at a glance.
- **Indexers built in.** Newznab and Torznab indexers, Nyaa, and public sites and private trackers from Prowlarr's indexer definitions, with health and rate limits on one page. No Prowlarr or Jackett needed. Private trackers work with a username and password, an API key or a cookie from your browser. Trackers that need FlareSolverr, a captcha at login or an exception for an invalid HTTPS certificate don't. See [adding a tracker](docs/install.md#private-trackers).
- **Download clients you never open.** omnarr runs and configures NZBGet for Usenet and qBittorrent for torrents, seeds to your goal, and can route torrents through a VPN (gluetun) that stops traffic when the tunnel drops.
- **Release choices.** Compare scores and rejection reasons in search results, pick by hand or let a release profile choose. See [when omnarr tries another release](ARCHITECTURE.md#jobs-and-failures).
- **Quality upgrades.** omnarr checks RSS and runs a weekly search for better releases. The upgrade plays by default. The old primary file and its original each stay on disk if you scanned that file or anyone has played it. omnarr can delete an unplayed download or an unplayed prepared copy, even one made from a scanned original.
- **Playback profiles.** Choose your platforms (desktop browser, Safari, Android phone, Android TV, Fire TV) and resolutions. See [how preparation and quality upgrades work](ARCHITECTURE.md#the-run).
- **Built-in Player.** Watch in a browser or on Fire TV and Android TV with per-Viewer accounts, resume positions and watched marks. Skip the intro and the credits, in a browser or on a TV with the remote, where omnarr finds them: in the file's chapters or, for a series, in the sound its episodes share. A film without such chapters gets no skip button, nor does an episode without them that has no other episode in its season to compare with. Library folders keep Jellyfin-safe names so your media stays portable.
- **Brings your existing media.** A scan finds the files already in your library folders, matches them to titles and lets you review what it couldn't match.
- **Problems in one place.** The Issues page lists what needs you, most with a fix action. Each episode has a timeline of every search, download and import, and a support bundle collects what a bug report needs.
- **Scene and anime numbering.** TheXEM and Anime-Lists map releases numbered differently from TMDB onto the right episode.
- **Safe upgrades of omnarr itself.** It backs up before it migrates, and tells you when a new release is out.

## Screenshots

<p align="center">
  <img alt="The library" src="docs/img/readme/library.png" width="100%">
</p>

<p align="center">
  <img alt="A series page with its seasons and episodes" src="docs/img/readme/series.png" width="100%">
</p>

<p align="center">
  <img alt="An episode downloading, with its timeline" src="docs/img/readme/item-downloading.png" width="100%">
</p>

<p align="center">
  <img alt="Issues and their fix actions" src="docs/img/readme/issues.png" width="100%">
</p>

<p align="center">
  <img alt="The scan of existing media" src="docs/img/readme/scan.png" width="100%">
</p>

<p align="center">
  <img alt="A release profile" src="docs/img/readme/release-profiles.png" width="100%">
</p>

<p align="center">
  <img alt="The library on a phone" src="docs/img/readme/library-phone.png" width="300">
</p>

## Install

omnarr runs on Docker Compose. The [installation guide](docs/install.md) lists the requirements and which release files to download. It covers first start, configuration, VPN setup, remote access behind your own HTTPS proxy, upgrades, backups, password reset and the TV app.

## Data sources

This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.

- [TMDB](https://www.themoviedb.org): titles, posters, seasons and air dates.
- [TheXEM](https://thexem.info): scene numbering, credited with thanks.
- [Anime-Lists](https://github.com/Anime-Lists/anime-lists): anime numbering and AniDB links, credited with thanks.
- Sonarr's scene mappings: scene titles and season numbers for series.

Each installation fetches these sources itself; the Docker images contain none of their data.

## Contributing

How to build, test and change omnarr is in [CONTRIBUTING.md](CONTRIBUTING.md); how it is put together is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Licence

GPL-3.0. See [LICENSE](LICENSE) and the dependency licences in [CONTRIBUTING.md](CONTRIBUTING.md#dependency-licences).
