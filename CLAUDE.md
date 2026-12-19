# Tele2Drive contributor handoff

This repository is the user's independent Tele2Drive project. Read [project rules](docs/RULES.md), [architecture](docs/ARCHITECTURE.md), [CI and releases](docs/CI.md), and [development status](docs/STATUS.md) before making changes.

Keep the project on the latest stable Electron, React/TSX, TypeScript, Tailwind, Oxlint and pnpm versions, using the pinned lockfile. Keep the original license and attribution intact. Work inside Tele2Drive only.

## Resume priorities

1. Check `git status`, the standalone remote and GitHub Actions. Finish any failing CI shard and verify exactly one latest release with Windows x64 `.exe`, macOS universal `.dmg`, and Linux x64 `.AppImage` assets. Keep previous CI packages and temporary successful-run artifacts pruned.
2. Verify the reliability fixes on a real Windows machine. Reproduce the reported slow upload, large upload failures, Explorer freezes and system slowdown after the app is closed to the tray. Test multi-GB files, repeated copies, cancellation, restart/resume, and sustained background CPU, disk, memory and process counts. Preserve incomplete writes and existing files.
3. Verify real macOS and Linux FUSE mounts and end-to-end transfers. Fix platform-specific bugs and document prerequisites accurately.
4. Investigate the remaining parent issues from [dimzfrantic/Tele2Drive/issues](https://github.com/dimzfrantic/Tele2Drive/issues), including proxies (#10/#11), local cache encryption (#12), and antivirus detection (#13). Do not claim upstream issues are fixed without reproducing them.
5. Continue the TSX migration by moving imperative UI state and event handling into typed React components while maintaining the secure preload API and existing UI tests.

Before committing, use `corepack pnpm test:ci` and review the staged file list. Keep dependencies, credentials and generated packages out of Git. Update `docs/STATUS.md` with actual verification results and unresolved blockers. Coordinate independent work in parallel where appropriate, with one integration commit per coherent change.
