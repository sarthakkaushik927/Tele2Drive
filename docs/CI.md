# CI and release pipeline

The packaging and publication workflow is `.github/workflows/release.yml`. `.github/workflows/ci.yml` independently runs lint/typecheck, test shards on Windows/macOS/Linux and Electron UI probes on Windows/Linux.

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

Each parallel build shard installs the frozen pnpm lockfile, compiles the Node-side TypeScript modules and React/Tailwind renderer, runs Oxlint, strict TypeScript checks and offline tests, fetches checksum-verified platform dependencies, builds the public Electron package, and checks its ASAR for compiled modules and private app-key exclusion.

| Platform | Download |
| --- | --- |
| Windows x64 | `Tele2Drive-Public-Setup.exe` |
| macOS universal | `Tele2Drive-Public-macOS.dmg` |
| Linux x64 | `Tele2Drive-Public-Linux.AppImage` |

All three shards must succeed before publishing. The publication job checks that its commit is still the head of `main`, publishes a draft only after all assets are present, then deletes earlier workflow-generated releases and tags. Artifacts use a one-day retention period and are deleted after successful publication. Pull requests build without publishing.

CI packages embed the published version's run number and attempt in `package.json` metadata. The app compares these build identifiers within a patch version, so a later push-generated release can trigger an update notice even when the base version has not changed.

## Local commands

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build:app
corepack pnpm test:ci
corepack pnpm start
```

For a public platform build, run `python build/fetch-vendor.py windows`, `macos` or `linux`, followed by `corepack pnpm dist:public`. Packages are unsigned. macOS and Linux require their filesystem driver prerequisites. The real mount integration tests remain separate from the CI HTTP test.

On Windows with WinFsp installed and the verified vendor binaries present, `corepack pnpm exec tsx test/test-drive.ts` mounts a disposable drive using local simulated Telegram storage. Add `--large` to also write 2051 MiB, verify nine segments and the complete SHA-256 hash, and require at least 7 GiB free in the temporary directory. Both tests unmount and clean the disposable files; neither uses a Telegram account.
