# CI and release pipeline

The workflow is `.github/workflows/release.yml`.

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

Each parallel build shard installs the frozen pnpm lockfile, builds the React/Tailwind renderer, runs Oxlint and offline tests, fetches checksum-verified platform dependencies, builds the public Electron package, and checks its ASAR for private app-key exclusion.

| Platform | Download |
| --- | --- |
| Windows x64 | `Tele2Drive-Public-Setup.exe` |
| macOS universal | `Tele2Drive-Public-macOS.dmg` |
| Linux x64 | `Tele2Drive-Public-Linux.AppImage` |

All three shards must succeed before publishing. The publication job checks that its commit is still the head of `main`, publishes a draft only after all assets are present, then deletes earlier workflow-generated releases and tags. Artifacts use a one-day retention period and are deleted after successful publication. Pull requests build without publishing.

## Local commands

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build:renderer
corepack pnpm test:ci
corepack pnpm start
```

For a public platform build, run `python build/fetch-vendor.py windows`, `macos` or `linux`, followed by `corepack pnpm dist:public`. Packages are unsigned. macOS and Linux require their filesystem driver prerequisites. The real mount integration tests remain separate from the CI HTTP test.
