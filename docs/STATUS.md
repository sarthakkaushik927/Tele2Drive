# Development status

## Implemented

- Transfer controls (`src/transferencias.ts`): pause, resume and cancel per transfer, pause all (also in the tray), speed, time left and recent uploads.
- Connection chooser: saved direct and proxy connections (encrypted `conexoesSalvas`), tested side by side without an app key, first-run step before sign-in, Settings > Connection.
- Thousands of small files: grouped publishing (`src/album.ts`), background grouped deletions (`src/exclusoes.ts`), constant-time index totals and message use counts, 24 rclone transfers with three large uploads at a time, eight upload connections with 16 parts in flight.
- Uploaded copies leave the rclone cache after 30 s by default (`apagarAposEnvio`). Settings > Storage & cache measures and clears every cache and keeps files waiting to upload.
- Download routes (`src/rotas.ts`, `src/baixador.ts`): regular and media-only addresses timed with real chunks, fastest used, others timed again every two minutes.
- Setup removes old copies in other folders or under the old name, and each start removes leftover update packages. See [CI and releases](CI.md).
- Independent public repository under `sarthakkaushik927/Tele2Drive`, with fresh Git history and preserved license attribution.
- Electron 45.8.2, pnpm 12.30.1, TypeScript 7.1.2, React 19.3.1, Oxlint 1.98.0 and Tailwind CSS 4.3.5. Dependency build scripts are explicitly allowed or denied in `pnpm-workspace.yaml`.
- Renderer fully in typed React components (`renderer/components/*.tsx`, `store.ts`, `api.ts`); `controller.js` removed. State pushes are coalesced per frame and ignored while the window is hidden. `tsc` runs in `test:ci`.
- Parallel Windows, macOS and Linux release workflow; one latest release with three stable asset names; earlier CI releases and run artifacts are deleted.
- Uploads (#4, #5, #9): four dedicated upload connections, a global cap of 12 parts in flight, 120 s part and 60 s download-chunk timeouts with reconnects, segment finalization overlapped with streaming, 256 MiB segments of 512 KiB parts, rollback of every uploaded segment on failure.
- Explorer freezes and background slowdown (#6): no state pushes to a hidden window, tray menu rebuilt only on change, background polling spaced out while hidden, routine disk writes asynchronous (log, index, index base, thumbnail list, mount setup), rclone `--dir-cache-time=30s`, `--timeout=15m`, `--vfs-cache-min-free-space=2G`.
- Quitting: every shutdown step time-boxed, forced exit after 25 s, rclone process tree always killed (also on crash, logoff and signals), leftover rclone from a previous session killed at start, upload warning shown with the window visible.
- Linux/macOS (#8, experimental): FUSE prerequisite check, stale FUSE mount detach before mount and after unmount, README prerequisites section.
- Cache encryption (#12): with the key loaded, rclone uses writes-only cache with a one-minute max age; pending uploads remain plaintext locally (documented, full-disk encryption recommended).
- Proxy backend (#10, #11): SOCKS5 and MTProto (16-byte and `dd` secrets), `tg://` and `t.me` link parsing, applied to the main client and the upload pool. FakeTLS `ee` secrets are rejected because GramJS does not support them.
- Configurable mounted volume label on Windows and macOS (#2).

- Proxy wiring is complete, including Options and pre-login UI, validation, connection testing, encrypted credential storage and rebuilding the Telegram connection without interrupting active uploads.
- #12 warning text is present in the Options encryption card and explains that pending uploads remain plaintext locally.
- #13: the runtime-generated PowerShell thumbnail worker has been removed. The actual antivirus detection still needs testing on a newly built installer.
- Stale rclone PID cleanup now checks the executable name on Windows, macOS and Linux before terminating a process. Unrelated processes are left running if the OS has reused a PID.
- Folder counts are computed in one file traversal with ancestor counting. Syncing with zero selected conversations no longer changes the index revision. Loading a valid index removes older complete temporary snapshots, preserving newer or unreadable snapshots.
- The patch version is now 0.11.2. CI packages carry their run/attempt identifier so the update checker detects newer push-generated builds of the same version.

- Public updates now download only the matching standalone GitHub release asset, check size and SHA-256, show progress, and wait for an explicit install click. Windows keeps an NSIS recovery copy. Linux stages an atomic AppImage replacement with a previous-file backup. macOS opens the verified DMG for manual Finder replacement because the release is unsigned and unnotarized.
- CI requires a shared notes file for GitHub and the packaged offline What's New dialog. The dialog is keyed by CI build and attempt. Tests run before release packaging. The publish job verifies the GitHub sizes and digests before making the three-asset draft public.
- The desktop app has a dedicated Updates screen and persistent light, dark and system appearance settings. The GitHub Pages landing page is published from the separate `gh-pages` branch.
- TeleDrive is the display and installer name. The repository slug, download asset filenames and profile name remain compatible with standalone Tele2Drive 0.11.2.

## Verification

On 2026-12-28:

- `test/test-transferencias.ts` covers pause, resume and cancel over real HTTP connections with simulated Telegram storage. With the pinned rclone (`serve webdav`, the same VFS write-back queue as the mount), files cancelled while paused were not sent again and a replaced file kept its previous version. This part is skipped where `vendor/rclone` is missing.
- The real Electron app (window, IPC, engine, local server) with a temporary profile and simulated Telegram: its buttons paused, resumed and cancelled a 48 MB upload, held a new one with Pause all, and resumed a paused download with a matching SHA-256.
- The same checks passed with a signed-in account on live Telegram, running from source on Windows: a 48 MB upload paused at 9.5 MB, resumed and finished; a 24 MB upload was held by Pause all and then cancelled; a download paused at 12 MB and resumed with a matching SHA-256. The test files were removed from Telegram. Files went through the local server directly, without a mounted drive.
- The packaged public app (unpacked build) passed on a real WinFsp mount with live Telegram and the Explorer copy engine: a 60 MB upload and a download were paused and resumed with a matching SHA-256, the drive kept answering while each was paused, a cancelled download ended the copy with an I/O device error, and a cancelled upload was not sent again. Cancelling an upload whose file is open in another program is refused with a message and the upload is kept.
- `test/test-drive.ts` passed on the real WinFsp mount with simulated storage.
- Every suite of `test:ci` and `test:ui` passed locally. Not verified: pauses longer than the two-hour rclone timeout. That test was started and stopped after about five minutes at the owner's request.

On 2026-12-25:

- Benchmark with a real rclone/WinFsp mount and 30,000 files already in the index; Telegram simulated with fixed delays. Before: 120 files of 4 KiB uploaded in 27.2 s with 120 publish calls, copies still in the cache after 45 s, deleted in 20.4 s with 120 calls. After: the same 120 files uploaded in 8.6 s with 13 publish calls and the copies were gone 31 s later; 500 files uploaded in 24.2 s with 51 calls and were deleted in 0.8 s with 5 calls. Real Telegram limits will change these times.
- The real app, with a temporary profile and no login, tested the direct connection against live Telegram (167 ms), reported two dead proxies as failed, and stored them encrypted. A working proxy was not available to test.
- Live probe without login: regular, static and media-only addresses accept the same auth key and answer requests. Download speed over them with a signed-in account is not verified.
- `test/test-installer.ts` passed with real NSIS installers around a dummy app. The elevated all-users path was not run.

On 2026-12-22:

- macOS FUSE regression tests cover missing kernel extensions for the current macOS release, compatible extensions, alternate FUSE installations, and actionable rclone startup errors. These checks are simulated on Windows. A real macOS mount remains pending.
- Updated the rclone pin to 1.76.1, downloaded and checksum-verified the Windows binary, and passed the real WinFsp integration with local simulated Telegram storage. A 2051 MiB write used nine segments and matched the original SHA-256 (30.5 seconds with other tests running). This is a local integration result.
- `corepack pnpm test:ci` passed with the updated FUSE and download behavior. Telegram download regression tests verify that existing Buffers are reused and non-Buffer byte arrays remain supported. The Electron UI test timed out waiting for the renderer to load, and the retry was stopped after displaying a blank test window.

On 2026-12-19:

- The standalone updater shipped in `v0.11.2-ci.8.1`. Hosted [CI](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50478868124) and [release packaging](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50478868126) passed, including silent NSIS replacement on a disposable Windows runner. The release contained one package per platform.
- The pre-updater hosted CI run [50475666004](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50475666004) and release run [50475666030](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50475666030) passed for `969ecfd`. GitHub listed a single `v0.11.2-ci.7.1` release and published sizes and SHA-256 digests for its three assets.
- New updater regression coverage includes invalid size and digest, partial download cleanup, a failed Windows backup leaving the original executable intact, failed Linux replacement leaving the original path intact, and offline notes displayed once per newer CI build. Playwright covers download progress, the explicit install action and the rejected-download UI. The hosted Windows release job additionally tests silent NSIS replacement on its disposable runner. Manual Windows wizard, real Linux desktop AppImage self-update and macOS Finder/Gatekeeper installation require separate device tests.
- The full local CI and Electron UI suites passed with the updater changes. The production downloader retrieved the 146,258,097-byte Windows asset from the preceding standalone GitHub release and verified its published size and SHA-256.
- CI run 3 succeeded on all three shards and published `v0.11.1-ci.3.1` with the Windows `.exe`, macOS universal `.dmg` and Linux `.AppImage`; run artifacts were deleted. That release predates the reliability commits above.
- Offline tests passed locally for every changed area: `test-upload-pipeline` (pool, global cap, dead-connection timeout, cancellation, 2051 MiB split into 9 segments, background finalization failure), `test-encerrar` (bounded quit with hung steps, process-tree kill, stale rclone cleanup, throttled state pushes, background intervals, rclone flags), `test-main-thread`, `test-fuse`, `test-cache-cifra`, `test-proxy`, plus the existing suite.
- Electron UI probes passed: login flow, update banner and the new React renderer probe (coalescing, hidden pause, actions).
- Resumed work: renderer build, strict typecheck, all 41 preload IPC declarations, full offline regression suite and HTTP integration passed locally with subprocess access. Oxlint reports existing warnings; no errors. The previous hosted test run failed because non-Windows stale PID cleanup did not verify process identity, and the older revision lacked typed proxy channels. Both are addressed.
- Hosted [CI run 50472198046](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50472198046) and [release run 50472198098](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50472198098) passed for commit `1fdc42d`. The repository held exactly one release `v0.11.1-ci.5.1` with all three platform assets. This preceded the subsequent optimization and TypeScript test changes.
- Hosted [CI run 50473415546](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50473415546) and [release run 50473415520](https://github.com/sarthakkaushik927/Tele2Drive/actions/runs/50473415520) passed for commit `293e66d`. The single retained release is `v0.11.2-ci.6.1`, with all three expected packages and the embedded build identifier verified by the release workflow.
- Strict TypeScript checks and migrated update, parent-folder and large-upload tests passed locally, as did the folder-count, no-op sync and temporary snapshot regressions. For the 0.11.2 patch, the frozen pnpm install, complete local CI suite and all three Electron UI probes passed.
- Real Windows WinFsp integration (local fake Telegram storage, pinned rclone 1.76.0): temporary `Z:` mount succeeded, authenticated read and a 12 MiB out-of-order write reached storage. The initial test revealed a close/rename race: zero-second write-back uploaded the previous filename before rclone applied the rename. WebDAV tracing reproduced it. A three-second write-back delay fixed the observed failure; the complete real-drive test then passed read, seek/resize, immediate rename, recursive deletion and unmount. The test removes its temporary data after unmounting.
- The optional `--large` real Windows drive regression passed with 2051 MiB, nine 256 MiB-or-smaller segments and identical reconstructed SHA-256. The mounted write and simulated storage verification took 24.5 seconds (the local WebDAV upload took 12 seconds). Recursive cancellation-free cleanup and unmount passed. These times measure local simulated storage, so they do not establish actual Telegram throughput.

All Telegram traffic in these tests is simulated. Not yet verified:

- Real upload throughput with the connection pool, multi-GB uploads, the 1.9 GB stall, and transfers through a real proxy.
- WinFsp/Explorer responsiveness over hours, CPU/memory/handles while hidden in the tray, quitting from the tray during a real Telegram upload, Windows logoff with the app running. The real WinFsp integration and 2051 MiB mounted-file regression passed against local simulated storage.
- Real macOS (macFUSE) and Linux (fuse3, AppImage on Ubuntu 22.04/24.04) mounts.
- An encrypted mount remounting when encryption is toggled.

## TODO

- Add a **Report a problem** button. Save the cause of a crash locally, offer a report at the next start, let the user read it first, and open a prefilled GitHub issue that the user submits. Remove phone numbers, names and file names from it, and never send anything without asking.
- TypeScript test migration completed: all 16 regression/integration suites now use `.ts` entry points, typed fixtures and the shared test runner. Commit `d51c1d1` passed the full `corepack pnpm test:ci` suite locally with strict typechecking and all sixteen tests. The real WinFsp integration was also verified through the TSX entry point.
- Node-side migration started with `src/proxy.ts`, `src/atualizacao.ts` and `src/cifra.ts`. Strict typechecking, the app build, direct CommonJS module-loading checks and the full regression suite pass locally. The build commands now compile the source modules and renderer, and public package verification checks for the compiled modules. Remaining Node modules, Electron main/preload and build helpers are pending.

## Remaining parent issues

The direct parent is [dimzfrantic/Tele2Drive](https://github.com/dimzfrantic/Tele2Drive/issues). No upstream issue is claimed fixed until reproduced and verified live.

- #4, #5, #6, #9: targeted fixes above, awaiting live tests.
- #10, #11: proxy backend, IPC and UI implemented; live proxy connections remain unverified.
- #12: retention shortened; pending uploads remain plaintext by design.
- #13: removed the PowerShell thumbnail worker identified as a likely trigger. Gather the Quick Heal detection name and a scan report for a new release before claiming resolution.
- #2: label option done; check Explorer shows it.
- #8: experimental Linux build; real-device test pending.
