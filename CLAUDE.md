# TeleDrive contributor handoff

This repository is the user's independent Tele2Drive project. Read [project rules](docs/RULES.md), [architecture](docs/ARCHITECTURE.md), [CI and releases](docs/CI.md), and [development status](docs/STATUS.md) before making changes.

The displayed product name is TeleDrive. Keep the `Tele2Drive` repository slug, public asset names, app profile name and installer IDs compatible with existing standalone builds.

Keep the project on the latest stable Electron, React/TSX, TypeScript, Tailwind, Oxlint and pnpm versions, using the pinned lockfile. Keep the original license and attribution intact. Work inside Tele2Drive only.

## Resume priorities

1. Check `git status`, the standalone remote and GitHub Actions. Finish any failing CI shard and verify exactly one latest release with Windows x64 `.exe`, macOS universal `.dmg`, and Linux x64 `.AppImage` assets. Keep previous CI packages and temporary successful-run artifacts pruned.
2. Smoke-test the standalone updater on real devices. Verify the NSIS wizard, AppImage replacement and Finder DMG flow, including interrupted installs and recovery. The inspected parent-checking 0.11.1 installer needs the one-time standalone migration documented in the README.
3. Verify the reliability fixes on a real Windows machine. Reproduce the reported slow upload, large upload failures, Explorer freezes and system slowdown after the app is closed to the tray. Test multi-GB files, repeated copies, cancellation, restart/resume, and sustained background CPU, disk, memory and process counts. Preserve incomplete writes and existing files.
4. Verify real macOS and Linux FUSE mounts and end-to-end transfers. Fix platform-specific bugs and document prerequisites accurately.
5. Verify the implemented proxy UI and connections (#10/#11), investigate local cache encryption (#12) and test a build without the removed PowerShell thumbnail worker for antivirus detection (#13). Do not claim upstream issues are fixed without reproducing them.
6. Continue the approved TypeScript migration of the remaining source modules, main process, preload and build helpers. The renderer and the regression suites are typed. The first production modules (`src/proxy.ts`, `src/atualizacao.ts`, `src/cifra.ts`) compile to CommonJS using `corepack pnpm build:node`; extend that command and ASAR check as more modules migrate. `corepack pnpm build:app` builds both the Node modules and renderer. Maintain the secure IPC API and UI tests.

Before committing, run `corepack pnpm test:ci` and `corepack pnpm test:ui` and review the staged file list. Follow the clean-code, SOLID, reuse and test requirements in [project rules](docs/RULES.md). Update [RELEASE_NOTES.md](RELEASE_NOTES.md) for each release. CI validates the notes, runs tests before packaging, and uses those notes for both the published release and the offline update dialog. Keep dependencies, credentials and generated packages out of Git. Update `docs/STATUS.md` with actual verification results and unresolved blockers. Coordinate independent work in parallel where appropriate, with one integration commit per coherent change.
