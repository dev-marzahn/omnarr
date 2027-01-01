# Contributing

## Setup

You need Bun 1.5.0, Node 22.18 or later, and Docker (codegen and the smoke test start a throwaway Convex backend).

Before each code commit, run these from the repository root. After changing a Convex schema or function, run the codegen script below first.

```sh
bun install
git fetch origin main
bun run check-changed
```

`check-changed` finds the files that differ from your branch's merge base with `origin/main`, committed, uncommitted or untracked, and runs only what they reach:

- **Always:** `vp check` (format, lint, types) on the whole repository.
- **Tests:** the test files that import a changed file, directly or through other files. A changed file that matches a package's `forceRerunTriggers` runs all of that package's tests; for the web app, that is every `.ts` and `.vue` file under `apps/web/`. A change to `bun.lock`, the root `tsconfig.json`, any `package.json` or any `vite.config.ts` runs every test in every package.
- **Nuxt build:** for a change in `apps/web/`, `packages/contracts/src/` or `packages/backend/convex/_generated/`, or to `bun.lock`, any `package.json`, or the root `tsconfig.json` or `vite.config.ts`.
- **Android check:** for a change in `apps/android/`, as described below.

It names the Nuxt build or the Android check when it skips one. It never bundles the worker or the backend image's scripts, and it runs no end-to-end scenario: [nightly](#test-tiers) runs those.

`bun run ready` is the full check that CI runs: it builds the web app, the worker and the backend image's scripts, then runs `vp check` and every workspace test. You don't need it before a commit.

**Slow tests.** `check-changed` fails when a test takes more than 2 seconds, and more than 2 seconds again when its file runs in a fresh process. It prints the test's file, name and time. Make the test faster, for example with less input or a fake clock instead of a real wait. A test that is slow because of what it needs may belong in an [end-to-end scenario](#test-tiers).

**Tests that read files.** If a test reads a file without importing it, add a glob for that file to `test.forceRerunTriggers` in the package's `vite.config.ts`. Otherwise `check-changed` skips the test when only that file changes. For example, with `configDefaults` imported from `vite-plus`:

```ts
forceRerunTriggers: [...configDefaults.forceRerunTriggers, '**/packages/<name>/test/fixtures/**'],
```

Start the glob with `**/`, because Vitest matches it against absolute paths. Keep the spread, because setting the option replaces Vitest's defaults.

Other scripts:

| Script                                                                                    | What it does                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run codegen`                                                                         | Rewrites convex-release's `migrations/_generated.ts` and `seeds/_generated.ts`, then regenerates `convex/_generated/` in `packages/backend`, `e2e/apps/upgrade-v1` and `e2e/apps/upgrade-v2` against a throwaway backend. Commit the result.                                                                                                                         |
| `bun run check-ports`                                                                     | Fails if a compose file publishes a port a download client or gluetun mustn't: any of NZBGet's or gluetun's, and any of qBittorrent's but its peer port, which only the direct layout publishes. In the shipped `compose.yml` and `compose.vpn.yml` it allows only the backend's, stream's and web app's ports, and checks [the images](#maintaining-release-files). |
| `bun run smoke`                                                                           | Deploys the backend to a throwaway backend and runs the built worker against it, with a matching and a mismatched protocol version. Run `bun run build` first.                                                                                                                                                                                                       |
| `bun run auth:schema`                                                                     | Regenerates the Better Auth component's schema after a change to `convex/authOptions.ts`, with the CLI's absolute path stripped from its header.                                                                                                                                                                                                                     |
| `bun run collect-titles -- --url <indexer> --categories 5000,2000 --pages 5 --out <file>` | Reads release titles and categories from your own Newznab or Torznab indexer (key in `COLLECT_INDEXER_KEY`) into a file outside the repository, for the parser corpus. It writes no GUID, URL or key.                                                                                                                                                                |

For workspace-wide tests and optional coverage, see the `test` and `coverage` scripts in [package.json](package.json). Run a single test file with `bunx vp test run <file>` in its workspace.

**Android TV app (`apps/android/`).** The Android build runs separately from `ready`, with a [fork of the Kotlin Toolchain](https://github.com/dev-marzahn/kotlin-toolchain). Run its commands from `apps/android/`. The script `./kotlin` downloads the version of the fork that it names, and the fork downloads the JDK and the parts of the Android SDK that your machine lacks.

[`project.yaml`](apps/android/project.yaml) lists the modules and the shared conventions' catalog and plugins. The build downloads the conventions from their signed Maven repository on GitHub Pages and refuses a catalog or plugin that the release key in `apps/android/trusted-keys/` didn't sign.

`./kotlin build` builds the debug APK and compiles the unit tests and the [walk through the TV app](#the-walk-through-the-tv-app). To build every variant, name them:

```sh
./kotlin build -v debug -v release -v smoke
```

The command leaves each APK in `build/tasks/`, such as `build/tasks/_app_buildAndroidRelease/app-release.apk`. The app's version comes from the environment variable `CONVENTIONS_VERSION`, and the key of the release APK from [four more](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/toolchain/app-version.md#signing-the-release). Without them, the version is `0.0.0` and the release APK is unsigned.

When a file under `apps/android/` has changed, `bun run check-changed` runs `./kotlin do affected-check` there:

- it builds what `./kotlin build` does;
- it runs every fast test your change can reach. A fast test is a unit test that isn't [marked heavy](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/quality.md#marking-a-test-heavy). A change to a build file runs them all.

It also reports the p90 of the time its tests took in the latest runs on your machine: nine in ten runs took that long or less. Until enough runs count, it prints how many it needs and how many it has. [The p90 of the test time](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/quality.md#the-p90-of-the-test-time) says which runs count and what to do when the output warns that the tests are slow. Here, make a slow test faster instead of marking it heavy: no workflow of this repository runs tests marked heavy, only `./kotlin do heavy-tests` does. [The affected check](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/toolchain/test-tiers.md#the-affected-check) explains how it picks the tests.

To check the rest, run:

- **`./kotlin do fast-check`** before you push. It builds the same and runs every fast test, typed detekt, the copy-paste check and `smokeOffline`. Detekt covers every module and every variant, the unit tests and the walk included.
- **`./kotlin build -v release -v smoke`** and **`./kotlin check lint -v release`** before the merge. The first compiles and shrinks the two variants that `fast-check` doesn't build. The second runs Android Lint on the release variant.

`./kotlin check` runs the fast tests, Android Lint on the debug variant and the other checks. To run one alone, name it: `./kotlin check detekt`, `copyPaste`, `smokeOffline`, `lint` or `tests`.

`fast-check`, `./kotlin check` and `smokeOffline` need macOS or Linux, because `smokeOffline` starts the shell script `kotlin`.

The `smoke` variant is the app that the walk uses: the release build, shrunk by the same R8 rules, but signed with the debug key and with a fake server inside the app (the module `fake-server`). Two checks keep it apart from the app people install:

- `smokeOffline` fails if the smoke variant could send a request off the device.
- Every build of the release APK fails if the app depends on `fake-server`, also through another module. `forbiddenDependencies` in [the app's `module.yaml`](apps/android/app/module.yaml) says so.

The copy-paste check flags repeated blocks of at least 17 Kotlin tokens in the sources of `app`, those of each variant included, and of `fake-server`. It leaves out imports, tests and generated code. Extract shared logic where you can. If a repeat belongs in both places, run `./kotlin do writeCopyPasteBaseline -m app`, which accepts every current match. Review the diff and commit [the baseline](apps/android/app/config/cpd/baseline.txt). A file rename can break a baseline match because it includes paths, not line numbers.

**End-to-end scenarios (`e2e/`).** Run one yourself to reproduce a nightly failure or to try a scenario you are writing: `node e2e/run.ts <scenario>` runs it in Docker, and `bun run e2e` runs them all. The `vpn` scenario runs gluetun and a WireGuard test server, so its Docker host must allow `NET_ADMIN` and `/dev/net/tun`. For `ui` and `screenshot` scenarios, first run `e2e/node_modules/.bin/playwright install chromium` from the root with the browser's system libraries installed. `e2e/host.ts` derives the default Compose project from the normalized, truncated checkout folder name. Set distinct `E2E_PROJECT` values for concurrent runs if names collide.

`E2E_CACHE` sets the shared cache root (default `~/.cache/omnarr-e2e`). `E2E_SLOTS` sets the number of slots under `<cache>/slots/` (default 2). Before starting a stack, a run reuses its project's slot or takes a free one. If it has to wait, it prints a message. After the run exits, another project can reclaim the slot once none of the first project's containers are running, even if you kept the stack with `E2E_KEEP=1`.

For the pipeline scenario, `generateMedia` in `e2e/stack.ts` skips setup if the file already exists in `e2e/fakes/usenet/media/`. Otherwise it generates any missing cache entry under `<cache>/media/`, then hard-links the cached file into the checkout or copies it if linking fails.

The `install` scenario (`node e2e/run.ts install`) checks installation and first run. See [the stack helper](e2e/stack.ts) for the Compose files and overrides it selects for each layout and image source.

The `stackUpgrade` scenario (`node e2e/run.ts stackUpgrade`) runs an upgrade with a migration and a downgrade by restore: it builds an older commit's images (`E2E_FROM_COMMIT`, default `2b7b5044`, as `0.1.0-p1`), this checkout's as `0.2.0-p2`, and a fixture backend with a migration that fails on purpose from `HEAD`, so commit first. With `E2E_FROM_VERSION` it starts from that GitHub release's files and images instead; `stable` picks the last stable release tagged in the checkout's history. Nightly uses `stable` and passes the images it built in `E2E_TO_IMAGES`, a JSON list, so the scenario doesn't build this checkout's. The Viewer watch-state survival check runs when upgrading from a release that ships the `stream` service (including the local default commit `2b7b5044`); against an older release without it, that check skips.

The `tv` scenario (`node e2e/run.ts tv`) runs the TV device-code sign-in, the "Who's watching?" Viewer picker and PIN screens with keyboard-only focus under the `OmnarrTV/` user agent, held arrow keys, Skip intro and seeking with the remote's keys, the message a TV or desktop browser shows when it can't reach the server, and the migration of Platform selections from a backup of the build at `TV_FROM_COMMIT` in `e2e/tv.e2e.ts`.

## Test tiers

- **Pull requests, merge queue groups (`merge_group`) and pushes to `main`** ([CI](.github/workflows/ci.yml)): two checks. `check / Run fastCheck` runs `ready` and `check-ports`, and verifies the migrations against the base branch or, on a push, against the commit before it. `android / Run fastCheck` runs the TV app's [`./kotlin do fast-check`](#setup), even if nothing under `apps/android/` changed, because a required check that doesn't run blocks the pull request.
- **Every pull request** ([size](.github/workflows/size.yml)): fails above 1,500 changed lines of code, added and deleted lines together. [Pull request size](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#pull-request-size) in the conventions lists what is left out of the count. Split a change that is over the limit. Only a mechanical change (a rename, a move, a generated migration) may get the `oversize` label instead, which lets it pass; say why in a line in the pull request's description.
- **Push to `main`** ([canary](.github/workflows/canary.yml)): publishes images and the signed TV APK once `./kotlin check smokeOffline` and the [walk through the TV app](#the-walk-through-the-tv-app) have passed, without waiting for nightly tests. It runs no Android Lint.
- **[Nightly](.github/workflows/nightly.yml)**: scheduled at 03:00 UTC or triggered by hand. A scheduled run skips everything if a nightly has already succeeded on the same commit. A run triggered by hand always tests on `main` and skips everything on any other branch. First come `ready` with `check-ports`, the TV app's `./kotlin do fast-check`, which includes `smokeOffline`, and Android Lint on its debug variant, the worker image tests, the deploy smoke test and the end-to-end scenarios. Android Lint on the TV app's release variant starts once the TV app's own checks have passed, whatever the other checks do. Once all the first checks have passed, nightly runs the walk through the TV app followed by 500 random input events, builds the images and the APK, and tests an upgrade from the latest stable release to the new images. It publishes only after all of these have passed.
- **[Drift](.github/workflows/drift.yml)**: scheduled every night at 02:45 UTC or triggered by hand, in its own workflow. The [drift check](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/keeping-up.md#the-drift-check) fails when the oldest pin of `dev-marzahn/conventions` has been superseded for more than 7 days.

Nightly is the only workflow that runs the end-to-end scenarios. If a change breaks one, the nightly after its merge fails and publishes nothing, but canary may already have published the change.

**Flaky tests.** When a TypeScript test or an Android unit test fails in CI, the result depends on whether the test has an open issue with the label `flaky-test` and whether the change can reach it:

| The failed test                                  | CI's check                                             |
| ------------------------------------------------ | ------------------------------------------------------ |
| Has no open issue, and the change can reach it   | Fails                                                  |
| Has no open issue, and the change can't reach it | Passes, and opens an issue for the test                |
| Has an open issue                                | Passes, and adds the failure to the issue as a comment |

The issue is titled `Flaky test: <test>`. For a TypeScript test, `<test>` is the path of the test file, such as `packages/parser/test/normalize.test.ts`; for an Android test, it is the test class. While the issue is open, no failure in that file or class fails the check, even if the change can reach it. Keep the label and the title, because CI finds the issue by them. The test's failures still count on your machine and in nightly, which runs every TypeScript test and the Android app's fast tests. Once you have fixed the test, close the issue: from the next run on, its failures count again.

More failures count in these cases:

- **On a push to `main`**, every failed test without an open issue fails the check.
- **When the change removes or renames a file, or changes one that selects no TypeScript test**, such as `bun.lock` or a file under `apps/android/`, every failed TypeScript test without an open issue fails the check. Markdown files are exempt.
- **When the build or `vp check` fails**, the check fails whatever issues are open, and no TypeScript test runs. In the TV app's check, a compile error, a detekt finding, a copied block or a failed `smokeOffline` also always fails the check.
- **When Vitest reports an unhandled error or a worker crashes**, the check fails whatever issues are open, even if every test passed.
- **When CI can't [write to the repository's issues](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#the-checks-permissions)**, as on a pull request from a fork whose token is read-only, or can't tell what the change reaches, every failed test fails the check, with or without an open issue.

[Flaky tests](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#flaky-tests) in the conventions has the full rules, and [its limits for TypeScript tests](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#limits-in-a-vitest-repo) say when CI can take a test for flaky although the change broke it.

**Adding a package with tests.** Add the folder of a new package that has a `test` script to the `packages` list in [`ci.yml`](.github/workflows/ci.yml). CI fails if a listed package leaves no test result. Nothing checks the list itself: the tests of a package that isn't on it still count when they run, but CI doesn't notice when they don't.

**Adding a test that needs an emulator, a browser, Docker or the network.** A check of the TV app on an emulator belongs in [the walk](#the-walk-through-the-tv-app). Any other test that needs a browser, Docker or the real network belongs in `e2e/` as a `<name>.e2e.ts` scenario rather than in `bun run ready`. Register it in `SCENARIOS` in `e2e/run.ts` with its `file`, its `kind` (`e2e`, `ui` or `screenshot`; `ui` and `screenshot` get Playwright Chromium) and its `feature` (grouped by feature, never by release). `bun run ready` fails if an `e2e/*.e2e.ts` file is unregistered or declares no valid `kind` or `feature`. Nightly needs no change: `e2e/nightly-jobs.ts` gives each scenario in `SCENARIOS` its own job, `End-to-end (<scenario>)`, except `stackUpgrade`, whose job is in `nightly.yml`. If a job fails, the run's artifact of the same name has the scenario's files. List scenarios with `node e2e/run.ts --list` (or `--list --kind <kind>`) and run one kind with `node e2e/run.ts --kind <kind>`.

### The walk through the TV app

The walk ([`AppWalk.kt`](apps/android/smoke-test/src/dev/marzahn/omnarr/tv/walk/AppWalk.kt)) is a test that uses the shrunk TV app on an emulator with the remote's keys. It fails if a screen doesn't show what it should, or if the app crashes or stops responding. It goes through:

- the address screen on a first start, with an address that isn't an omnarr server and then a right one;
- a stand-in for the Player page, a video in full screen, and Back out of it;
- the error screen and "Try again";
- "Change server";
- a second start, which opens the stand-in directly.

The stand-in comes from the fake server, so the walk checks neither the web app's own pages nor the server. The [end-to-end scenarios](#test-tiers) do.

**When you change a TV app screen**, check whether the walk or the fake server needs the same change. The walk finds the address field and the full-screen video by their view ids and everything else by its text, and moves between buttons in a fixed order. The fake server is the module `apps/android/fake-server/`. `app/src@smoke/` plugs it into the app's `ServerAccess` interface, and its page calls the app's `window.OmnarrTV` bridge. No pull request check runs the walk, so a mismatch first fails canary, after the merge. `./kotlin build -v smoke` from `apps/android/` compiles the smoke variant, the fake server and the walk on your machine, which finds a mismatch that doesn't compile. To run the walk before the merge, push your branch and start canary on it:

```sh
gh workflow run canary.yml --ref <branch>
```

On any branch but `main`, canary runs only `smokeOffline` and the walk, and publishes nothing. If you can't start workflows in this repository, push the branch to your fork, enable Actions there and add `-R <you>/omnarr`.

**When the walk fails**, canary or nightly publishes nothing, and the channel stays on its last published build. Open the failed run on GitHub: its summary says what failed. For a crash it has the stack trace, for a failed walk the name of the step, such as "Play a video in full screen", and what didn't show. The run's artifact, `smoke-canary-smoke-test-api-37.0` or `smoke-nightly-smoke-test-api-37.0`, has the logs and the R8 mapping. [When the smoke job fails](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#when-the-smoke-job-fails) shows how to turn the stack trace back into the app's own names and how to read the list of suspect commits.

## Images and releases

The project ships three images. Build them from the repository root:

```sh
docker build -f packages/backend/Dockerfile -t omnarr-backend .
docker build -f apps/worker/Dockerfile -t omnarr-worker .
docker build -f apps/web/Dockerfile -t omnarr-web .
```

- **`omnarr-backend`** is convex-release's combined image with the platform's bundle. On every start convex-release runs two hooks (`packages/backend/image/hooks.ts`): `pre-push` sets the deployment variables from `.env` and `backend-secrets` before the first push, and `post-apply` runs the reference seeds. It manages only its own variables, never convex-release's `CONVEX_RELEASE_*`. The image also carries `reset-admin-password` (`image/reset.ts`). Its base tag is the catalog's `@dev-marzahn/convex-release` version with `-runtime` appended; bump the version, the tag and its digest together.
- **`omnarr-worker`** also runs the one-shot `setup` service: `setup` (secrets, the setup password, the `/data` tree and `./definitions`, `setup-clients`, owners) and `show-setup-password` (`apps/worker/src/setup/setup.ts`).
- **`omnarr-web`** serves the built app from Nuxt's Node server. It reads the URLs from its environment when it starts, never at build.

**Versions.** All three images read their version from `APP_VERSION` when they start. Without it, they use the `OMNARR_VERSION` build argument, which defaults to `0.0.0-dev`. Canary, nightly and the release workflow set `APP_VERSION` on the finished images. The backend records its version when it applies a release, and System shows it. The web image shows its version on the About page. The worker puts its version in the support bundle and in its default user agent for indexer sites and the definitions download. The web image also reads `APP_CHANNEL` (`canary`, `nightly` or `release`) at the start: the channel or, without one, the version decides which [unfinished features](#feature-flags) are on. The TV app gets its version name and code from the environment variable `CONVENTIONS_VERSION`, which every workflow that publishes the APK sets. For a build by hand, set it to `X.Y.Z`; without it, the version is `0.0.0`. [The app's version on the Kotlin Toolchain fork](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/toolchain/app-version.md) describes the variable and links to the accepted formats and the version codes.

**The compose files' omnarr images.** `compose.yml` and `compose.vpn.merged.yml` name the three omnarr images with the tag `${OMNARR_TAG:-100}`. `100` is the image tag of the highest 100.x release, so an install runs the newest release it has pulled unless [`OMNARR_TAG`](docs/install.md#configuration) names another tag. Images and compose files can therefore be from different commits:

- An install keeps its compose files when `docker compose pull` brings newer images.
- A [Coolify install](docs/install.md#coolify-and-other-compose-front-ends) takes the compose file from `main`, which can be newer than the release it runs.

**Rolling prereleases.** Canary and nightly call workflows from `dev-marzahn/conventions`, except for one job each. Canary's `smoke-offline` runs `smokeOffline`, which none of the shared workflows it calls runs. Nightly's `release-lint` runs Android Lint on the TV app's release variant, because the shared nightly lints only the debug variant. [Test tiers](#test-tiers) says what each checks before it publishes. A run on `main`:

1. Works out the version `<last stable>+<commits since>.<short sha>`.
2. Builds the three images for amd64 and arm64, sets that version and the channel on them as `APP_VERSION` and `APP_CHANNEL`, and pushes them to GHCR without a tag.
3. Builds the TV app's APK with the same version, signed in the `signing` environment without waiting for approval. Its name is always `omnarr-tv-canary.apk` or `omnarr-tv-nightly.apk`.
4. Moves the channel's Git tag and replaces its prerelease, titled with the channel and the version without its short sha (`Canary 100.0.2+5`, `Nightly 100.0.2+5`). The notes list the changes since the channel's previous build and since the last stable tag.
5. Moves the image tag `canary` or `nightly`.

**A channel's compose files.** The prerelease has the APK, `compose.yml`, `compose.vpn.yml`, `compose.vpn.merged.yml` and `.env.example` (as `env.example`). The compose files are attached as committed, so they run the newest 100.x release, not the channel's images, until you [set `OMNARR_TAG`](docs/install.md#trying-a-canary-or-nightly).

**When a channel doesn't move.** A run can end green and publish nothing, for example when a signing secret is missing: [Canary and nightly](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#canary-and-nightly) lists the cases. If an image build, the job that publishes the prerelease or the job that moves the image tags fails, [When an image run fails](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#when-an-image-run-fails) says what the run left behind and whether to rerun it.

**Conventions pins.** Every pin of `dev-marzahn/conventions` moves together: the workflows that the files in `.github/workflows` call, the catalog and plugins in `apps/android/project.yaml`, the `testing` library in `apps/android/app/module.yaml`, and the links in this file. The plugins work only with [the version of the Kotlin Toolchain fork that built them](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/toolchain/plugins.md#the-version-of-the-fork), which `apps/android/kotlin` and `kotlin.bat` name. If a release needs another version of the fork, change both in one pull request. A version bump leaves `apps/android/trusted-keys/` alone: it holds the release key, not a version. `renovate.json` extends the conventions' Renovate preset.

**When GitHub has no runner.** If a canary or nightly fails only because GitHub found no runner for a job, the [retry workflow](.github/workflows/retry.yml) starts the failed jobs again, and the jobs that depend on them. [When GitHub has no runner](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#when-github-has-no-runner) in the conventions lists when it leaves a run alone.

**Release notes.** Write the pull request title as a Conventional Commit: its squash subject becomes one line in the notes. `cliff.toml` groups `feat` and `fix` first, then other changes, then project maintenance (`ci`, `test`, `chore`, `build`). A release's notes list the commits between the last stable tag and the nightly it promotes. Preview the same change list locally, substituting the last stable tag and the commit to ship:

```sh
bunx git-cliff@2.14.2 v100.0.2..main
```

### Making a release

A release is a nightly under a version number: it has the nightly's images and a TV app built again from the nightly's commit. The [release workflow](.github/workflows/release.yml) only calls workflows from `dev-marzahn/conventions`, runs no tests of its own and commits nothing. [Promoting a nightly](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#promoting-a-nightly) describes its jobs. The repository needs the [one-time setup](#release-setup) first.

1. **Pick a nightly.** The notes of the [current nightly](https://github.com/dev-marzahn/omnarr/releases/tag/nightly) start with its commit. An older one works while GitHub [keeps its run's artifacts](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#promoting-an-image), if its commit has the script `apps/android/kotlin`, which builds the release's APK. The command under [Promoting a nightly](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#promoting-a-nightly) lists the commits of the latest green runs.
2. **Start the workflow** with Actions › Release › Run workflow on `main`, or from a checkout:

   ```sh
   gh workflow run release.yml --ref main -f version=X.Y.Z -f nightly=<commit>
   ```

   The version has three numbers and no suffix. It is `100.0.0` or higher, and higher than the last stable release in the nightly's history. The workflow refuses any other version before it builds anything. Without a commit, the workflow takes the current nightly.

3. **Approve it.** Once the images and the APK are made, the run waits for a reviewer of the `release` environment. Read the notes in the run's summary, then approve or reject under **Review deployments**. [The review before a release](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#the-review-before-a-release) says what has passed by then.
4. **Say in the notes if an update needs new compose files.** [Upgrades](docs/install.md#upgrades) sends users to the notes for that, and the workflow writes them from commit subjects alone. Edit the published release.

**What is published**, after the approval:

- the tag `vX.Y.Z` on the nightly's commit;
- the GitHub release `X.Y.Z` with its notes, `compose.yml`, `compose.vpn.yml`, `compose.vpn.merged.yml` and `.env.example` (as `env.example`) from that commit, `omnarr-tv-X.Y.Z.apk`, and `SHA256SUMS`. Each file has [an attestation](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#checking-a-releases-files) that shows where it comes from;
- the image tags `X.Y.Z` and, where no higher release has them, `X.Y`, `X` and `latest`. The tag `100` brings the release to every install that doesn't set `OMNARR_TAG`, at its next pull.

**When the run stops**, its log says why. No release is public until the job `Publish the release` passes. After fixing the cause, choose **Re-run failed jobs**, unless one of these says otherwise:

| What stopped                                                                | What to do                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The check of the version or the nightly, the images, or the release's files | Look up the message in [When a promotion is refused](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#when-a-promotion-is-refused).                                                                                                                      |
| The APK                                                                     | See [What fails](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#what-fails) in signing.                                                                                                                                                                |
| The review was rejected or expired                                          | See [When a release is rejected or expires](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#when-a-release-is-rejected-or-expires).                                                                                                                     |
| `GitHub does not let this run create the tag`                               | `main` has other workflow files than the nightly. Run the command that the log prints, then re-run the failed job and approve it again. See [When GitHub refuses the tag](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#when-github-refuses-the-tag). |
| `image-tags`                                                                | The release is public, but installs don't get it yet, because `100` hasn't moved. Re-run the failed job. If it fails again, see [When the image tags don't move](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#when-the-image-tags-dont-move).        |

### Release setup

As a repository admin, do this once. Run the linked commands in a checkout.

1. Create two environments that deploy only from `main`:
   - [`release`](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#setting-up-release), with a required reviewer. The job that publishes a release runs in it. [Check it](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#checking-release) before the first release: without a reviewer, a release is published without a review.
   - [`signing`](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#setting-up-signing-and-publishing), without reviewers. Canary, nightly and a release each sign the TV app's APK in it. Skip the linked section's commands for `publishing`: they are for npm packages.
2. [Store the APK signing key](https://github.com/dev-marzahn/conventions/blob/111.1.0/docs/workflows.md#storing-the-key) in `signing` alone, as the linked script does. For an existing app, use its original keystore, because Android installs an update only if it has the same key. For a first build, generate one outside the checkout:

   ```sh
   keytool -genkeypair -v -keystore omnarr-tv.jks -storetype PKCS12 -alias omnarr -keyalg RSA -keysize 2048 -validity 10000
   ```

   For this file, enter `omnarr` as the alias and the keystore password for both passwords. Back up the keystore and credentials offline before you delete the local copy.

3. Store a TMDB API Read Access Token as the repository secret `TMDB_TOKEN`. Canary and nightly build it into the backend image. Without it, each install has to [set its own](docs/install.md#configuration).
4. Install the [Renovate app](https://github.com/apps/renovate) on the repository. `main`'s rulesets must require a merge queue and the checks `check / Run fastCheck`, `android / Run fastCheck` and `pr-size / Count changed lines`.

Before the first nightly on a fork, push a stable release's tag from `dev-marzahn/omnarr` (`vX.Y.Z`, without a suffix) to the fork. `stackUpgrade` takes the highest such tag in the history of the fork's `main`, downloads `compose.yml` and `compose.vpn.yml` from the upstream release at that tag and runs that release's images. The job doesn't sign in to a registry, so those images and the fork's own must be public.

### Maintaining release files

**`compose.vpn.merged.yml`** is `compose.yml` with `compose.vpn.yml` merged over it, the VPN layout in one file for front ends that ignore `COMPOSE_FILE`. It is generated: change the two source files, then run `node scripts/merge-vpn-compose.ts`. A unit test fails while it is out of date, and nightly's `compose` scenario fails if it differs from what `docker compose -f compose.yml -f compose.vpn.yml config` resolves to.

**A third-party pin** (NZBGet, qBittorrent, gluetun) changes its tag and digest together, in its own pull request, in every file that pins the image:

- NZBGet: `compose.yml`, `e2e/compose.wireguard.test.yml` and `e2e/stack.ts`;
- qBittorrent: `compose.yml`;
- gluetun: `compose.vpn.yml` and `e2e/compose.wireguard.test.yml`;
- all three: the table under [Dependency licences](#dependency-licences).

Then regenerate `compose.vpn.merged.yml`. For a client (NZBGet or qBittorrent), [re-record the adapter's fixtures](#download-client-fixtures) in the same pull request. In the shipped files, `bun run check-ports` fails on a third-party image without a digest, and on an omnarr image whose tag isn't `${OMNARR_TAG:-<major version>}`, such as `${OMNARR_TAG:-100}`, with the same major version as the others.

**100.x upgrades:** keep the full migration sequence and preserve the applied reference-seed records (`packages/backend/convex/seeds/_reference.ts`).

## Feature flags

Hide an unfinished web feature behind a flag in `apps/web/lib/features.ts`, so it can merge to `main` without showing in a release. The channel and version the web image [starts with](#images-and-releases) decide whether flags are on, so the same image can run with them on or off.

| `APP_CHANNEL`                      | Version                                                           | Flags |
| ---------------------------------- | ----------------------------------------------------------------- | ----- |
| `canary` or `nightly`              | any                                                               | on    |
| any other value, such as `release` | any                                                               | off   |
| not set                            | with a `+`, as canary and nightly have (`100.0.2+70.bf58534`)     | on    |
| not set                            | `0.0.0-dev`, the default of an image, `nuxt dev` and `nuxt build` | on    |
| not set                            | any other, such as a release's                                    | off   |

**Add a flag.** Add an entry such as `myFeature: unreleased` to the object `featuresOf` returns, and cover it in `apps/web/test/features.test.ts`. Wherever the feature shows, including its pages and links, check `useFeatures().myFeature`. `vp check` rejects a name that has no entry in `.ts` files only: it doesn't type-check `.vue` files, where a misspelt name counts as off in every build.

**See it locally.** Flags are on when you run `bun run dev` in `apps/web`. They are also on in the `omnarr-web` image that the command under [Images and releases](#images-and-releases) builds. To see what a release shows, start that image with a release version:

```sh
docker run --rm -p 3000:3000 -e APP_VERSION=100.0.0 -e APP_CHANNEL=release omnarr-web
```

**Remove a flag when its feature is ready for release.** First list every use from the repository root:

```sh
git grep -n myFeature -- apps/web
```

Delete the checks, the test cases and the entry in the same change. The next release then includes the feature. Search again afterwards: a check left in a `.vue` file passes `vp check` and counts as off in every build.

## Metadata in development

- **No built-in TMDB token in source builds.** Image builds in CI put it into the backend image as a build secret; it is never in the repository. To run the backend against TMDB, set your own API Read Access Token as `TMDB_API_TOKEN` on the deployment. For local fixtures, start `node e2e/fakes/tmdb/server.ts` with its defaults. On a development deployment without a saved user token, set `TMDB_API_TOKEN=test-tmdb-key`. Set both `TMDB_API_URL` and `TMDB_IMAGE_URL` to the fake's origin as seen by the backend (for example `http://127.0.0.1:8000` if they share a network namespace).
- **Never commit upstream data.** TMDB responses, XEM maps and Anime-Lists files must not be copied into the repository or an image: their terms don't allow it. Tests use hand-written fixtures in the sources' shapes, with made-up titles and IDs: `e2e/fakes/tmdb/fixtures.ts` and `packages/backend/test/fixtures/`.
- **Tests never call upstream services.** `useMetadataFakes` in `packages/backend/test/setup.ts` serves TMDB, TheXEM and Anime-Lists to the backend from those fixtures.

## The contracts rule

`packages/contracts` holds every Zod (v4) schema that crosses a process boundary: DTOs, job payloads and results, the protocol version, and the state and failure enums. Convex validators are derived from these schemas with `convex-helpers/server/zod4` (`zodToConvex`, `zodToConvexFields`, `zCustomQuery`, `zCustomMutation`); never write a validator twice. Don't use `zod/v3` or the deprecated `convex-helpers/server/zod`.

It also holds the pure rules that must be the same in every process that applies them, beside the schemas they read: the seed goal (`seedGoal.ts`), the stream token (`stream.ts`), which browser origin is the web app's (`webOrigin.ts`, for the backend's sign-in and the stream service's CORS), and when a position marks a title watched or is offered to resume from (`watchRules.ts`). Such a rule takes plain values and has no I/O, so the backend, the worker and the web app can each import it.

Every public Convex function is built from a wrapper in `convex/lib/functions.ts` and declares a `returns` schema; a function without one fails when its module loads. The wrapper names the caller it checks: `adminQuery`, `adminMutation` and `adminAction` an admin session, `viewerQuery` and `viewerMutation` a Viewer session, `deviceQuery` and `deviceMutation` a TV's device token, `workerQuery` and `workerMutation` the worker token. Only `anyCallerQuery`, the first run's `setupQuery` and `setupAction`, and the TV sign-in's `codeFlowMutation` check no caller. `anyCallerQuery` is for `player.deletedAccounts` alone, which says which of the given accounts were deleted: a deleted account has no session to ask with. Use `adminAction` for work such as external requests, paged reads (`system.librarySize`) and password hashing (`api/viewers.ts`). Keep client credentials out of web responses. The worker needs them to configure clients: `jobs/clients.ts` returns them in `DesiredClients` through `desired`.

Any breaking change to `packages/contracts` raises `PROTOCOL_VERSION`.

## Parser corpus

`packages/parser/test/golden/` holds the release-title parser's golden corpus; [its README](packages/parser/test/golden/README.md) has the line format and the coverage rule. A case follows these rules:

- Write the expected fields by hand from what the title says, never by copying the parser's output.
- Collect `indexer` titles with `bun run collect-titles` into a file outside the repository and pick from it.
- Never take titles from another project's tests (Sonarr, Radarr or any other).
- A parser bug fix adds the failing title first.

`@ctrl/video-filename-parser` is pinned exactly. A bump is its own pull request, in which the corpus passes unchanged or each changed expectation is edited by hand and reviewed.

## Shipped profiles

The release profiles the platform ships live in `packages/scoring/src/shipped/v<N>/`, one frozen module set per version. A content change is a new `shipped/v<N>/` version and a new reference seed file in `packages/backend/convex/referenceSeeds/`; applied seeds and old version modules are never edited. The group-tier names in `shipped/groupTiers.ts` are the only data taken from TRaSH Guides: names only, transcribed by hand, with the commit they were read at in the file's header.

## Changing `pipelineRun`

The pipeline workflow is defined through `@dev-marzahn/convex-workflow-migrations`. Runs in flight must survive every upgrade:

- Each change to the step sequence ships a `migration(id, …)` in `define({ migrations })` that rewrites a run's recorded history into the shape the current code expects.
- The migration list is append-only: never remove, rename or reorder a migration, and never roll a release back below an applied migration. Roll forward instead.
- A step function is referenced by its Convex function path. Renaming one needs an `h.rename` migration plus an alias export of the old name, kept for all of 100.x. The workflow's own name, `pipeline/workflow:pipelineRun`, is permanent.
- Arguments of a step that may already be queued only gain optional fields.
- Add a hand-built history for each new wait point to `packages/backend/test/histories/pipelineRun.ts`; the replay and fingerprint tests must pass.

## Architecture

Convex owns state; the worker owns effects. The components, the library data model, the pipeline from search to Player and where each lives in the tree are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Engineering rules

- **Put the most precise request first.** After paging a request, `nextRequest` (`packages/backend/convex/indexers/requestPlan.ts`) skips further steps if it found an accepted release. A title match alone blocks non-`title` fallbacks but allows another `title` step within budget. Test both outcomes.
- **A data migration is frozen once it ships.** It runs on installations you never see, possibly releases later, so it can't depend on code that a later change may alter, and it has to fit Convex's transaction limits on the largest rows it touches: the default batch of 100 rows over rows of up to 900 KB passes 16 MiB per transaction and never finishes. Set `batchSize` from the largest row the migration reads, and write with `ctx.db` inside the migration instead of calling a shared helper.
- **A stored enum value never changes meaning.** Tables like `searchAttempts` have no retention, so old rows stay on screen for good, and a value given a narrower meaning makes them say something false. Give a new meaning a new value. Keep the old value in a stored schema in `packages/contracts` (`Stored…`: the live enum plus the legacy literal, like `StoredIndexerSkip`), used by `schema.ts` and the DTOs, show it with its old wording, and test a legacy row.
- **A retry loop ends, and a purge pages by rows written.** A self-rescheduling mutation with no end runs forever without anyone seeing it, and a delete paged by parent records can pass Convex's write limit on one large parent and then fail on every retry. Every self-rescheduling mutation carries its start time, stops at a limit kept in `packages/contracts` and raises a dismissable Issue with a fix action. A delete that walks a tree charges a row budget per transaction and stops at a point in its step order it can resume from.
- **A step that deletes library files runs last and checks every earlier file.** Deleting a file that still plays loses the user's media. Run the delete after every other step, once the new Primary is in place and probed, and check each earlier file before it goes: never a file with `origin: 'scan'`, one from the same `candidateId`, or one that ever played. Test a scanned and a failed-import case.

## Dependency licences

The platform's own code is GPL-3.0. Each project image carries `/licenses`: the platform's `LICENSE` and `THIRD_PARTY_NOTICES.md`, written by `scripts/notices.ts` in its build stage from `bun.lock` and each bundled package's licence file. The worker's also holds `packages.txt` (its Debian packages by `dpkg-query -W`, with the source offer) and `ffmpeg-configure.txt`.

| Package                                                                                                                                                                                                                 | Licence                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `convex`, `convex-helpers`, `convex-test`, `@convex-dev/workflow`, `@convex-dev/workpool`, `@convex-dev/migrations`, `@convex-dev/better-auth`                                                                          | Apache-2.0                                                                                                           |
| `@dev-marzahn/convex-release`                                                                                                                                                                                           | MPL-2.0                                                                                                              |
| `@dev-marzahn/convex-workflow-migrations`                                                                                                                                                                               | MPL-2.0 AND Apache-2.0                                                                                               |
| `better-auth`, `auth` (its CLI), `zod`, `nuxt`, `@nuxt/ui`, `vue`, `tailwindcss`, `vite-plus`                                                                                                                           | MIT                                                                                                                  |
| `typescript`                                                                                                                                                                                                            | Apache-2.0                                                                                                           |
| `yaml`                                                                                                                                                                                                                  | ISC                                                                                                                  |
| `fast-xml-parser` (Anime-Lists' XML, indexer feeds)                                                                                                                                                                     | MIT                                                                                                                  |
| `htmlparser2` (Nyaa's HTML listing), and its `dom-serializer`                                                                                                                                                           | MIT                                                                                                                  |
| `css-select` (the listing's rows), and `domhandler`, `domutils`, `domelementtype`, `entities`, `css-what`, `nth-check` (theirs)                                                                                         | BSD-2-Clause                                                                                                         |
| `boolbase` (`css-select`'s)                                                                                                                                                                                             | ISC                                                                                                                  |
| `cheerio` (the definition engine's HTML and XML selectors), and its `parse5`, `parse5-htmlparser2-tree-adapter`, `parse5-parser-stream`, `undici`, `whatwg-mimetype`, `encoding-sniffer`, `iconv-lite`, `safer-buffer`  | MIT                                                                                                                  |
| `cheerio-select` (`cheerio`'s), and `domhandler` 5, `domutils`, `css-select` 5 (its versions)                                                                                                                           | BSD-2-Clause                                                                                                         |
| `fflate` (the worker unpacks site definitions)                                                                                                                                                                          | MIT                                                                                                                  |
| `re2js` (the scorer: scene-mapping release filters, matched in linear time)                                                                                                                                             | MIT                                                                                                                  |
| `yaml` in the worker (definition files)                                                                                                                                                                                 | ISC                                                                                                                  |
| **Ported from Prowlarr** (`apps/worker/src/sites/`: template, filters, dates, sizes, selectors, JSON paths, request, login, parse, download; each names its Prowlarr source at commit `46c468c` and says it's modified) | GPL-3.0                                                                                                              |
| Prowlarr's site definitions: **never in the repository or an image**; each instance downloads them at run time. The tests' definitions are written for omnarr.                                                          | (not distributed)                                                                                                    |
| `@ctrl/video-filename-parser`                                                                                                                                                                                           | MIT                                                                                                                  |
| TRaSH Guides release-group names (data transcribed into `packages/scoring/src/shipped/groupTiers.ts`)                                                                                                                   | MIT                                                                                                                  |
| The Convex backend (in the backend image)                                                                                                                                                                               | FSL-1.1-Apache-2.0                                                                                                   |
| ffmpeg 7.1 (Debian trixie's build in the worker image: `--enable-gpl`, no `--enable-nonfree`, no fdk-aac)                                                                                                               | GPL-2.0-or-later as built                                                                                            |
| libx264, libx265 (ffmpeg's H.264 and HEVC encoders)                                                                                                                                                                     | GPL-2.0-or-later                                                                                                     |
| libsvtav1 (ffmpeg's AV1 encoder, with the AOM patent licence)                                                                                                                                                           | BSD-3-Clause-Clear                                                                                                   |
| libopus (ffmpeg's Opus encoder)                                                                                                                                                                                         | BSD-3-Clause                                                                                                         |
| libmp3lame (ffmpeg's MP3 encoder)                                                                                                                                                                                       | LGPL-2.0-or-later                                                                                                    |
| zimg (ffmpeg's `zscale` filter)                                                                                                                                                                                         | WTFPL-2                                                                                                              |
| libass (ffmpeg's `subtitles` filter)                                                                                                                                                                                    | ISC                                                                                                                  |
| `unar`, `lsar` (The Unarchiver, Debian package `unar` 1.10.8, in the worker image; per its Debian copyright file, a few files BSD-3-Clause or ISC)                                                                      | LGPL-2.1-or-later                                                                                                    |
| NZBGet, its own image `nzbgetcom/nzbget:v26.3@sha256:f451d98066cbc0c108146420a61a60f7638de50e067738951461e0105eeaa56d`, called over its API only                                                                        | GPL-2.0                                                                                                              |
| qBittorrent, its own image `qbittorrentofficial/qbittorrent-nox:5.3.0-2@sha256:43b2d352cf76330a7ca34c7320b9b74227d6f31e662e0e123d0457206b09a7ea`, called over its WebUI API only                                        | GPL-2.0-or-later (source), GPL-3.0-or-later (binaries), with an OpenSSL linking exception; image build files GPL-3.0 |
| Gluetun, its own image `qmcgaw/gluetun:v3.41.3@sha256:fa19cc76b2af13d57a8d3dc3066f2ada061b1c761b8aecf989b3877c0486e027`, given config files and read over its control API only                                          | MIT                                                                                                                  |
| Node.js (the runtime of the worker and web images, and of the backend's base image)                                                                                                                                     | MIT                                                                                                                  |
| convex-release's entrypoint and health check (the backend's base image `ghcr.io/dev-marzahn/convex-release`, unchanged)                                                                                                 | MPL-2.0                                                                                                              |
| The worker's Debian trixie packages, by exact version in `/licenses/packages.txt`; source offer through `snapshot.debian.org`, copyright files kept in `/usr/share/doc`                                                 | per package (GPL-2.0-or-later, LGPL, BSD, MIT and others)                                                            |
| WireGuard test server, e2e only and never shipped: `linuxserver/wireguard:1.0.20260223-r0-ls129@sha256:236f9a9a89c701bc83f6d41007157dc77361114d14e56a08e846bb4499622e97` (`e2e/compose.wireguard.test.yml`)             | GPL-3.0                                                                                                              |

## Download-client fixtures

The NZBGet and qBittorrent adapters' tests run against fixtures recorded from the pinned images (`apps/worker/test/fixtures/nzbget/`, `apps/worker/test/fixtures/qbittorrent/`). To bump a client's version, change its pin as [Maintaining release files](#maintaining-release-files) describes. The same pull request also:

- re-records the fixtures from the new version as [NZBGet's](apps/worker/test/fixtures/nzbget/README.md) or [qBittorrent's](apps/worker/test/fixtures/qbittorrent/README.md) fixture README describes, never against a public news server or tracker, with each case added the way the adapter adds it, and marks hand-written entries as derived or synthetic;
- checks the info hashes the new version reports for the recorded `.torrent` files (`apps/worker/src/release/torrent.ts`);
- changes the client's state table (`apps/worker/src/failures.ts`) together with its fixtures, never one without the other: a status the new version adds stays `unknownClientFailure` until a row maps it.

## Media fixtures

The worker's media tests run real ffmpeg, ffprobe, `lsar` and `unar` against committed fixtures in `apps/worker/test/fixtures/media/`. [Its README](apps/worker/test/fixtures/media/README.md) has every file, how it was made and what the tools do with it.

- **Commit generated media.** CI never regenerates them.
- **No non-free tool at run time.** RARLAB's `rar` only made the RAR sets; nothing in the repository or an image runs it, and only the free `unar` reads them.
- **Hand-written ffprobe JSON says so.** Its file name starts with `handwritten-`; replace it with a recording from a real sample when one is at hand.
- **Run tests with the available tools.** A missing tool skips the tests that require it unless `OMNARR_REQUIRE_MEDIA_TOOLS=1` makes that absence an error. The worker Dockerfile's `test` stage sets the flag for nightly.
