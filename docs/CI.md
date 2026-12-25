# CI and release pipeline

The packaging and publication workflow is `.github/workflows/release.yml`. It runs on pushes to `main` and pull requests targeting `main`, including all platform tests and applicable Electron UI probes. `.github/workflows/ci.yml` provides test-only runs for pull requests targeting other branches and manual dispatch.

```mermaid
flowchart TD
    Push[Push to main or PR] --> Win[Windows x64 NSIS]
    Push --> Mac[macOS universal DMG]
    Push --> Linux[Linux x64 AppImage]
    Win --> Publish[Publish latest release on main]
    Mac --> Publish
    Linux --> Publish
    Publish --> Cleanup[Remove previous CI releases and temporary artifacts]
```

Each parallel shard requires a nonempty `RELEASE_NOTES.md`, runs lint, strict TypeScript checks and regression tests before packaging, then fetches checksum-verified vendor dependencies and builds its public package. Windows and Linux also run the Electron UI suite, including the Playwright updater check, before packaging. Each shard checks its ASAR for compiled modules, the CI build ID, the exact release-notes bytes and private app-key exclusion. The Windows shard exercises NSIS installation and replacement on the disposable runner.

| Platform | Download |
| --- | --- |
| Windows x64 | `Tele2Drive-Public-Setup.exe` |
| macOS universal | `Tele2Drive-Public-macOS.dmg` |
| Linux x64 | `Tele2Drive-Public-Linux.AppImage` |

All three shards must succeed before publishing. The publication job checks that the commit is still the head of `main`, stages exactly the three packages in a draft, compares GitHub's published asset sizes and SHA-256 digests with the local files, and uses `RELEASE_NOTES.md` as the release body. It publishes the draft as latest, removes earlier workflow-generated releases and tags, and deletes successful-run artifacts. Artifacts use a one-day retention period. Pull requests build without publishing.

Update `RELEASE_NOTES.md` with the user-facing changes and migration instructions for each release. Keep it under 8 KiB. The app uses the bundled copy for the first launch after an update even offline. The packaged run number and attempt distinguish builds with the same base version. First-time installations establish the baseline.

Public builds check the standalone project. In the **Updates** screen, **Check for updates** downloads and verifies the package before enabling **Install Update**. Windows launches assisted NSIS setup after keeping a recovery copy. Linux atomically replaces a writable AppImage and keeps the old image until the replacement launches. macOS uses an unsigned, unnotarized DMG and a manual Finder replacement with a user-kept backup. See the [README update steps](../README.md#update-tele2drive).

Old copies are removed as follows. User data in `%APPDATA%` and the separate personal build are never touched.

- **Windows Setup** ([build/installer.nsh](../build/installer.nsh)) closes the app and its rclone child in the old folder, then removes the registered copy, unregistered copies under the current or old (`Tele2Drive Public`) name in the known folders, dead shortcuts and the installer cached in `%LOCALAPPDATA%\tele2drive-updater`. A folder counts as ours only when it holds this product's executable or uninstaller, and only packaged files are deleted from leftovers. When installing for one user over an all-users copy, the wizard asks first because Windows needs administrator permission; a silent setup leaves that copy in place.
- **On each start of a CI build**, the app deletes packages and recovery copies in `updates/<build>` and Linux `.previous-<build>` files whose target build is the running one or older, including after a manual install. While an update is still pending, its package and recovery copy are kept.
- **macOS** offers once to move a `Tele2Drive Public.app` beside the running app to the Trash, after checking its bundle ID.

`corepack pnpm exec tsx test/test-installer.ts` checks the Windows part with real NSIS installers built around a dummy app that has its own app ID. It takes about two minutes, briefly shows a setup window, and cleans up after itself. It is not part of `test:ci`, and it does not cover elevation: test the all-users path by hand on a disposable machine.

The inspected Tele2Drive Public 0.11.1 EXE checks the parent repository, `dimzfrantic/Tele2Drive`. Install a package from the standalone Tele2Drive repository once to switch its release checks.

TeleDrive keeps the standalone `sarthakkaushik927/Tele2Drive` URL and the three existing release asset filenames for installed 0.11.2 builds. The Electron package name and platform app IDs stay stable to preserve profiles and installer upgrades.

## Local commands

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm test:ci
corepack pnpm test:ui
corepack pnpm start
```

For a public platform build, run `python build/fetch-vendor.py windows`, `macos` or `linux`, followed by `corepack pnpm dist:public`. Packages are unsigned. macOS and Linux require their filesystem driver prerequisites. The real mount integration tests remain separate from the CI HTTP test.

On Windows with WinFsp installed and the verified vendor binaries present, `corepack pnpm exec tsx test/test-drive.ts` mounts a disposable drive using local simulated Telegram storage. Add `--large` to also write 2051 MiB, verify nine segments and the complete SHA-256 hash, and require at least 7 GiB free in the temporary directory. Both tests unmount and clean the disposable files; neither uses a Telegram account.
