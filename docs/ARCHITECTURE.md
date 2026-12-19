# Architecture

Tele2Drive is an Electron desktop client that exposes a private Telegram channel as a local filesystem. The independent project preserves the licenses and credits of Xerife TeleDisco and dimzfrantic/Tele2Drive.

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
| `renderer/App.tsx`, `renderer/entry.tsx` | React component markup and bundled renderer entry point |
| `renderer/controller.js` | Existing UI state, event handlers and IPC calls |
| `renderer/tailwind.css`, `renderer/style.css` | Tailwind utility layer and project styles |
| `src/engine.js` | Login, local index, mount lifecycle, synchronization and state |
| `src/webdav.js` | Local authenticated filesystem protocol, streaming writes and reads |
| `src/telegram.js` | Telegram requests, multipart uploads, downloads and bounded preview work |
| `src/mount.js` | rclone, WinFsp or FUSE mount and account-scoped cache recovery |
| `src/index-store.js` | File and directory metadata and index persistence |
| `src/previas.js`, `src/miniaturas.js` | Bounded read cache and optional Windows thumbnails |
| `src/cifra.js` | Optional file encryption and key wrapping |

## Upload and mount lifecycle

File managers may seek, preallocate and resize files. The rclone write cache stages files locally and uploads them when closed. Full cache mode also caches reads. Uploads commit to the index only after all Telegram segments complete. New segments are at most 256 MiB, with 512 KiB Telegram parts. Existing indexes remain readable.

Dirty cached files are retained across unmounts. Stable, account-scoped mount names isolate pending uploads between Telegram accounts and channels. Preview work is bounded and yields to active uploads. Windows shell thumbnails are optional and disabled by default.

Windows mounts use a drive letter with WinFsp. macOS and Linux use `~/Tele2Drive` with their native FUSE prerequisites. macOS/Linux integration remains experimental until real-device tests pass.

## Data boundaries

The WebDAV server listens on loopback and authenticates requests with an ephemeral token. The renderer communicates via the restricted preload API. Public packages exclude the Telegram app key. Local credentials, sessions, cached files and generated artifacts must never be committed.
