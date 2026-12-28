# Architecture

Tele2Drive is an Electron desktop client that exposes a private Telegram channel as a local filesystem. It is MIT-licensed; see `LICENSE` for the credit to Xerife TeleDisco and dimzfrantic/Tele2Drive.

```mermaid
flowchart LR
    UI[React TSX renderer] -->|preload IPC| Main[Electron main process]
    Main --> Engine[Engine]
    Engine --> Index[Local and Telegram index]
    Engine --> WebDAV[Loopback WebDAV server]
    WebDAV --> Telegram[GramJS and Telegram]
    Rclone[rclone mount] --> WebDAV
    Files[Operating system file manager] --> Rclone
```

## Components

| Path | Responsibility |
| --- | --- |
| `main.js`, `preload.js` | Electron lifecycle, native integrations, IPC and local credential storage |
| `renderer/entry.tsx`, `renderer/App.tsx` | Bundled renderer entry point and panel layout |
| `renderer/components/*.tsx` | Typed React panels: login, drive, sync, options, shell |
| `renderer/store.ts`, `renderer/actions.ts`, `renderer/api.ts` | External store (coalesced, paused while hidden), actions and the typed preload API |
| `renderer/tailwind.css`, `renderer/style.css` | Tailwind utility layer and project styles |
| `src/engine.js` | Login, local index, mount lifecycle, synchronization and state |
| `src/webdav.js` | Local authenticated filesystem protocol, streaming writes and reads |
| `src/telegram.js` | Telegram requests, pooled multipart uploads, downloads and bounded preview work |
| `src/album.ts` | Publishes small files that are ready together in one Telegram call |
| `src/exclusoes.ts` | Background deletions, up to 100 messages per call, kept on disk until done |
| `src/rotas.ts`, `src/baixador.ts` | Times the addresses of a data centre and downloads through the fastest |
| `src/transferencias.ts` | Pause, resume and cancel state of transfers, their speed and the recent uploads |
| `src/conexoes.ts` | Saved direct and proxy connections, side-by-side tests |
| `src/cache-local.ts` | Measures and clears the local caches; never touches files waiting to upload |
| `src/proxy.ts` | Typed SOCKS5/MTProto proxy validation and proxy link parsing |
| `src/mount.js` | rclone, WinFsp or FUSE mount, process-tree cleanup, stale-mount recovery and account-scoped cache recovery |
| `src/index-store.js` | File and directory metadata and index persistence |
| `src/previas.js` | Bounded read cache and preview prefetching |
| `src/cifra.ts` | Optional file encryption and key wrapping |
| `src/atualizacao.ts` | Version/build comparison and latest-release lookup |

The Node-side TypeScript modules are compiled to CommonJS by `corepack pnpm build:node`. Existing JavaScript consumers continue to load their compiled `.js` paths, and the release workflow verifies those files inside the packaged ASAR. Generated JavaScript is ignored by Git, alongside the generated renderer bundle.

## Upload and mount lifecycle

File managers may seek, preallocate and resize files. The rclone write cache stages files locally and begins upload after a three-second delay following close, allowing immediate rename operations to settle. Full cache mode also caches reads. Uploads commit to the index only after all Telegram segments complete. New segments are at most 256 MiB, with 512 KiB Telegram parts. Existing indexes remain readable.

Upload parts travel over a pool of eight dedicated MTProto connections (same auth key, separate sessions), with at most 16 parts in flight across all uploads. rclone may send 24 files at a time so that small ones can be grouped; the WebDAV server lets only three files over 10 MiB upload at once, which is why rclone's `--timeout` is two hours.

When several files of up to 10 MiB are in progress, each is prepared with `messages.uploadMedia` and up to 10 are published by one `messages.sendMultiMedia`. Every file keeps its own message. A DELETE changes the index and returns; the messages are deleted in the background after checking again that no file uses them.

Downloads use up to eight connections with one request each. The first chunks are spread over the regular and media-only addresses of the data centre, the rest use the fastest, and the others are timed again every two minutes with real chunks. With an MTProto proxy, or when no address answers, GramJS' own connection is used. Every part attempt times out after 120 s and every download chunk after 60 s, so a dead socket after sleep or a network change cannot hang a transfer. Segment N is finalized in the background while segment N+1 streams.

A pause belongs to the file, so a request that rclone repeats stays paused. The server stops reading the request body, the parts in flight finish, and a large file gives its slot to the next one. Node cannot see a closed connection it is not reading, so a paused request is dropped when its file is sent again, moved or deleted. Cancelling an upload deletes the file through the mounted drive, otherwise rclone would send it again from its cache; the DELETE this causes is ignored when it would remove an older version already on Telegram. Pauses are kept in memory only.

Unless the user turns it off, uploaded copies are evicted from the cache after 30 s without use. That is longer than the index takes to be saved (5 s at most), so a crash cannot lose both the copy and its record. When the encryption key is loaded, rclone also runs with `--vfs-cache-mode=writes`, and evicts after at most a minute. Files still waiting to upload stay in the cache unencrypted; full-disk encryption is the documented protection.

Dirty cached files are retained across unmounts. Stable, account-scoped mount names isolate pending uploads between Telegram accounts and channels. Preview work is bounded and yields to active uploads. Windows Explorer generates thumbnails through its native file-manager behavior; Tele2Drive no longer launches a PowerShell thumbnail worker.

Windows mounts use a drive letter with WinFsp. macOS and Linux use `~/Tele2Drive` with their native FUSE prerequisites. macOS/Linux integration remains experimental until real-device tests pass.

## Resource and shutdown model

The Electron main process also serves WebDAV, so anything that blocks it stalls rclone and therefore Explorer. Routine disk writes (log, index, index base copy, thumbnail list) are asynchronous; only the final shutdown save is synchronous. While the window is hidden in the tray, state pushes to the renderer stop, the tray menu is rebuilt only on change and background polling is spaced out (changes every 5 min, folders every 10 min, full reconciliation every 30 min).

The index keeps running totals and a use count per Telegram message, so deletes and state pushes do not scan it. It is saved at most 5 s after a change and backed up to Telegram at most 5 min after, even while files keep coming. Folder counts are reused for at least 2 s while files change. Sync with no selected conversations avoids redundant index backup. Valid older abandoned numbered index snapshots are removed after loading the committed index, while potentially newer or unreadable snapshots are retained.

Quitting is bounded: every shutdown step is time-boxed, the whole rclone process tree is killed (`taskkill /T /F` on Windows), and a forced exit follows after 25 s. The rclone PID is recorded so a leftover process from a crash is killed at the next start. On macOS and Linux a dead FUSE mount is detached before mounting and after unmounting.

## Data boundaries

The WebDAV server listens on loopback and authenticates requests with an ephemeral token. The renderer communicates via the restricted preload API. Public packages exclude the Telegram app key. Local credentials, sessions, cached files and generated artifacts must never be committed.
