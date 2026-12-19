# Development status

## Implemented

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

## Verification

On 2026-12-19:

- CI run 3 succeeded on all three shards and published `v0.11.1-ci.3.1` with the Windows `.exe`, macOS universal `.dmg` and Linux `.AppImage`; run artifacts were deleted. That release predates the reliability commits above.
- Offline tests passed locally for every changed area: `test-upload-pipeline` (pool, global cap, dead-connection timeout, cancellation, 2051 MiB split into 9 segments, background finalization failure), `test-encerrar` (bounded quit with hung steps, process-tree kill, stale rclone cleanup, throttled state pushes, background intervals, rclone flags), `test-main-thread`, `test-fuse`, `test-cache-cifra`, `test-proxy`, plus the existing suite.
- Electron UI probes passed: login flow, update banner and the new React renderer probe (coalescing, hidden pause, actions).
- Resumed work: renderer build, strict typecheck, all 41 preload IPC declarations, full offline regression suite and HTTP integration passed locally with subprocess access. Oxlint reports existing warnings; no errors. The previous hosted test run failed because non-Windows stale PID cleanup did not verify process identity, and the older revision lacked typed proxy channels. Both are addressed in the current local revision; awaiting a fresh hosted run.

All Telegram traffic in these tests is simulated. Not yet verified:

- Real upload throughput with the connection pool, multi-GB uploads, the 1.9 GB stall, and transfers through a real proxy.
- WinFsp/Explorer responsiveness over hours, CPU/memory/handles while hidden in the tray, quitting from the tray during a real upload, Windows logoff with the app running.
- Real macOS (macFUSE) and Linux (fuse3, AppImage on Ubuntu 22.04/24.04) mounts.
- An encrypted mount remounting when encryption is toggled.

## TODO

- Convert the main-process JavaScript (`main.js`, `preload.js`, `src/`, `build/`, `test/`) to TypeScript, tests first. Approved by the owner on 2026-12-19; start after the in-progress items land.
- `src/pastas.js` `lista()` costs folders × files (cached in the engine now); `sincronizar()` marks the index changed even with no chats selected.
- Clean up leftover `indice.json.*.tmp` files on load.

## Remaining parent issues

The direct parent is [dimzfrantic/Tele2Drive](https://github.com/dimzfrantic/Tele2Drive/issues). No upstream issue is claimed fixed until reproduced and verified live.

- #4, #5, #6, #9: targeted fixes above, awaiting live tests.
- #10, #11: proxy backend, IPC and UI implemented; live proxy connections remain unverified.
- #12: retention shortened; pending uploads remain plaintext by design.
- #13: removed the PowerShell thumbnail worker identified as a likely trigger. Gather the Quick Heal detection name and a scan report for a new release before claiming resolution.
- #2: label option done; check Explorer shows it.
- #8: experimental Linux build; real-device test pending.
