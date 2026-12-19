<p align="center">
  <img src="assets/icon.png" width="128" alt="Tele2Drive icon">
</p>

<h1 align="center">Tele2Drive</h1>

<p align="center">
  <b>Turn Telegram into a drive on Windows, macOS and Linux.</b><br>
  Browse your files in your file manager with everything stored in a private channel of your own Telegram account.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.11.2%20beta-2AABEE?style=for-the-badge" alt="Version 0.11.2 beta">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-2B2B2B?style=for-the-badge&logo=windows" alt="Windows 10 and 11">
  <img src="https://img.shields.io/badge/UI-English-3DFF9A?style=for-the-badge" alt="English UI">
</p>

> [!IMPORTANT]
> **This is an unofficial English fork.** Tele2Drive is a modified copy of
> [Xerife TeleDisco](https://github.com/XerifeTech-code/xerife-teledisco) by **Xerife Tech**,
> translated to English and rebranded. All credit for the original program goes to Xerife Tech.
> This fork is not affiliated with Xerife Tech or with Telegram.

> [!WARNING]
> **Beta: test it with files you can afford to lose.** The program may still have bugs nobody has
> found yet. Do not put family photos, personal documents or the only copy of anything in here.
> Keep anything irreplaceable somewhere else too.

---

## What it is

Tele2Drive mounts Telegram as a **disk drive**. After signing in, a drive letter appears in Windows
File Explorer, or a `~/Tele2Drive` folder on macOS and Linux.
Behind the scenes each file becomes a message in a private channel named **Tele2Drive**, created
automatically in your own account.

Telegram does not limit how much you store in total, only the size of a single file (2 GB).
Tele2Drive splits larger files into parts automatically, so from your side it is **unlimited
space with no file-size limit**.

## Download

| File | What it is |
|---|---|
| [**Tele2Drive-Public-Setup.exe**](../../releases/latest/download/Tele2Drive-Public-Setup.exe) | Installs with a shortcut, starts with Windows and installs WinFsp |
| [**Tele2Drive-Public-macOS.dmg**](../../releases/latest/download/Tele2Drive-Public-macOS.dmg) | Universal macOS disk image; requires macFUSE (experimental) |
| [**Tele2Drive-Public-Linux.AppImage**](../../releases/latest/download/Tele2Drive-Public-Linux.AppImage) | Linux x64 AppImage; requires FUSE (experimental) |

All releases ship **without a Telegram app key**: on first run you paste your own `api_id`/`api_hash`
from [my.telegram.org](https://my.telegram.org) (*API development tools*) — see
[Telegram app key](#telegram-app-key-api_id--api_hash) below.

Requirements: Windows 10/11 x64, macOS with macFUSE, or Linux x64 with FUSE, plus a Telegram account.
The packages are unsigned. macOS and Linux support is experimental until real-device mounting and upload tests pass.

### macOS and Linux prerequisites (experimental)

macOS and Linux support has passed automated checks only. It has not yet been verified on real devices.

- **Mount folder:** the drive appears at `~/Tele2Drive`, which must be an empty folder (it is created if missing).
  If a previous run crashed and left a dead mount there, Tele2Drive tries to detach it
  (`fusermount3 -uz`, `fusermount -uz`, `umount -l` on Linux; `umount`, `diskutil unmount force` on macOS).
- **macOS:** install [macFUSE](https://macfuse.github.io), then allow its system extension in
  System Settings › Privacy & Security (Apple silicon may require enabling kernel extensions in
  Recovery mode first) and restart.
- **Linux, mounting:** rclone needs FUSE 3: install `fuse3` (`sudo apt install fuse3`,
  `sudo dnf install fuse3`, `sudo pacman -S fuse3`).
- **Linux, running the AppImage:** AppImages need FUSE 2. On Ubuntu 22.04 and later install
  `libfuse2` (`libfuse2t64` on 24.04); this does not replace `fuse3`.
- **Ubuntu 24.04 and later:** AppArmor restricts unprivileged user namespaces, so Electron's sandbox
  can fail to start the AppImage. Prefer an AppArmor profile for the AppImage. Running it with
  `--no-sandbox` works, but it turns off Chromium's sandbox, so use it only as a temporary workaround.

## Features

- **Easy sign-in:** QR code (default) or phone number, with two-step verification support.
- **Saved login:** signs in by itself on start and after a reboot; without internet it keeps
  retrying instead of losing the session.
- **Drive in File Explorer:** drive letter of your choice, mounted automatically.
- **Write cache:** files are staged locally to support normal file-manager seeking and resizing,
  then uploaded after a short write-back delay when the file closes. Full cache mode also caches reads. Choose the cache
  location and size in Options. Pending uploads remain on disk until Telegram confirms them.
- **Optional encryption:** enable it in Options and every file is encrypted on your PC (AES-256)
  before it goes to Telegram. Only a scrambled file with a random name remains there — nobody can
  open it, not even Telegram itself. It only opens through Tele2Drive, with your account and your
  password. Off by default.
- **Sync schedule:** every 5 minutes up to once a day, or daily at a time you choose.
- **Files of any size:** split into parts of up to 2 GB without you noticing.
- **Move, rename and copy without re-uploading anything:** only the index changes.
- **Import what is already in Telegram:** pull files from Saved Messages, groups and channels,
  organised into Photos, Videos, Music, Documents, Programs, Archives and Other, using no extra
  space.
- **Folders = private channels:** each folder created on the drive becomes a private channel, and
  each private channel created on your phone becomes a folder. Works both ways, renaming included.
- **Several computers:** sign in with the same account on another PC and the drive looks the same;
  changes are merged instead of one PC overwriting the other.
- **Fast icons and thumbnails:** a bounded read cache keeps the start of each file (and the icon
  section of `.exe` files), so Explorer draws icons and thumbnails on demand without full downloads.
  Tele2Drive does not run any background thumbnail or PowerShell worker.
- **System tray:** closing the window does not unmount anything; the app keeps running quietly.
- **Update notice:** once a day the app asks GitHub whether a newer release exists and shows a
  banner with a link to it. Nothing is downloaded or installed automatically.
- **Log file** (`registro.log` inside the data folder) for troubleshooting.

## How it works

```
File manager ───────► Mounted drive (rclone + platform mount driver)
                          │ WebDAV on 127.0.0.1 (random port + token)
                          ▼
                 built-in server (src/webdav.js)
                   │ index: folders/files → messages   (src/index-store.js)
                   ▼
                 Telegram — private channel "Tele2Drive"   (src/telegram.js, GramJS/MTProto)
```

- Every file becomes a message (document) in the private channel; anything above 256 MiB is split
  into parts.
- **Streaming upload:** staged bytes are sent to Telegram in 512 KiB chunks, several at
  a time. A file only enters the index after Telegram confirms it.
- **Encryption (optional):** AES-256-CTR per file with a random master key. The index only holds
  that key "wrapped" by your password (scrypt + AES-256-GCM); on the PC it is protected by Windows
  (DPAPI). CTR mode allows opening any slice (video, thumbnail) without downloading the whole file.
- The **index** lives in `dados\indice.json` and also in the channel (a pinned message). On a new
  PC the app finds the channel and restores the index; with two PCs the indexes are merged
  three-way.
- Reads happen on demand: opening a video does not download the whole file. For icons and
  thumbnails only the start of the file is read (and the icon section of `.exe` files).
- The local server only accepts connections from `127.0.0.1` with a token regenerated on every
  mount.

## Telegram app key (api_id / api_hash)

Tele2Drive talks to the **official Telegram API** through [GramJS](https://github.com/gram-js/gramjs),
the same public API Telegram offers to developers who build their own clients. To use it, an
application has to be registered at [my.telegram.org](https://my.telegram.org) (*API development
tools*), which hands out two values:

| Value | What it is |
|---|---|
| `api_id` | number that identifies the application to Telegram |
| `api_hash` | secret code that goes with the `api_id` |

There are two ways to supply a key:

1. **Built in** — `src/chave-api.dat` is baked into the build, so whoever installs it only has to
   sign in. This is how the personal build works.
2. **Your own** — *Options › Telegram app key › Use my own api_id and api_hash*. The **public**
   build ships without a key, so it opens on this form. The hash is stored in `config.json`
   encrypted with Windows DPAPI and is never shown again after saving. Changing the key signs the
   user out, because the session belongs to the old `api_id`.

**Why the key is not in this repository:** the API terms require every developer to keep their
`api_hash` secret. If it were public, anyone could use it in other programs, and abuse could get
the key blocked. `src/chave-api.dat` is therefore gitignored, and so is `.apikey.txt`. If you build
from source, register your own application and write your key:

```bash
node build/definir-chave.js <api_id> <api_hash>
```

Never use the keys of official Telegram clients (Android, iPhone, Desktop): it is against the terms
and can get accounts blocked.

> Tele2Drive uses the official API but is not made by or affiliated with Telegram.

## FAQ

**Is it official? Is it safe for my account?** It uses the official Telegram API with its own key,
registered at Telegram's developer portal. It is not a Telegram app, but it connects the way
Telegram allows and documents.

**Is it free?** Yes. The space comes from your own Telegram account, which is free. No Premium
needed.

**Can anyone else see my files?** No. They live in private channels of your account with no public
link. The program has no server of its own.

**If I uninstall it, do I lose my files?** No. Everything stays in your Telegram; install it again,
sign in with the same account and the drive comes back.

**What is it not good for?** Files that change all the time (databases, an installed game). Use it
to store and read: photos, videos, documents, installers, courses and backups.

**Why does uploading take time?** Files are staged in the configured write cache and sent to
Telegram after closing. Throughput depends on the Telegram connection and server response. Use
the transfer status to confirm the upload has completed before removing the original file.

**What if I forget the encryption password?** Encrypted files cannot be recovered by anyone.
That is why it is optional and off by default. Write the password down somewhere safe.

**Is WinFsp required?** It ships with the installer. Without it the app falls back to the native
Windows mode, limited to 50 MB per file.

## Build from source

Requires **Node.js 24** and Corepack (pnpm is pinned in `package.json`).

```bash
git clone https://github.com/sarthakkaushik927/Tele2Drive.git
cd tele2drive
corepack enable
corepack pnpm install --frozen-lockfile
```

1. **Telegram app key:** create an app at [my.telegram.org](https://my.telegram.org) → *API
   development tools* and store your `api_id`/`api_hash` (written encrypted to
   `src/chave-api.dat`, which is not in the repository):
   ```bash
   node build/definir-chave.js <api_id> <api_hash>
   ```
2. **Support binaries** in `vendor/` (not in the repository, they are binaries):
   - `vendor/rclone.exe` — [rclone for Windows 64-bit](https://rclone.org/downloads/) (MIT)
   - `vendor/winfsp.msi` — [WinFsp 2.x](https://github.com/winfsp/winfsp/releases) (GPLv3 with
     FLOSS exception)
3. Run and build (download the matching verified vendor binaries with `python build/fetch-vendor.py windows`, `macos`, or `linux`):
   - `rodar.bat` — open in development mode
   - `corepack pnpm test:ci` — lint, offline and HTTP integration tests
   - `corepack pnpm test` — includes the real Windows drive test (requires WinFsp)
   - `corepack pnpm dist:personal` — Windows local build with app key embedded
   - `corepack pnpm dist:public` — public package into `dist-public/` (no app key; the user enters
     their own)
   - `corepack pnpm dist` — both

### Automated releases

Every push to `main` runs Windows, macOS and Linux build shards in parallel. After all three pass,
GitHub Actions publishes a new latest release with the three packages and removes previous CI releases
and temporary build artifacts. Pull requests build and test without publishing. Releases are unsigned.

Helper scripts:

| Command | What it does |
|---|---|
| `node build/verify-asar.js [--public]` | checks a packaged bundle: English UI, categories, key present (personal) or absent (public) |
| `node build/check-wiring.js` | every element id used by the renderer exists in the HTML |
| `node build/verify-login-flow.js` | drives the login screen in Electron |
| `npm run clean` | removes electron-builder/NSIS staging left in `%TEMP%` (`-- --all` also removes `dist\win-unpacked`) |
| `python3 build/gerar-icone-tele2drive.py` | regenerates `assets/icon.png` and `assets/icon.ico` |

Build notes, the differences against upstream and the known limitations are in
[PROJECT-NOTES.md](PROJECT-NOTES.md).

## Project structure

| Folder / file | What it is |
|---|---|
| `main.js`, `preload.js` | Electron main process, tray and the safe bridge to the UI |
| `renderer/` | React/TSX interface, Tailwind CSS and renderer controller |
| `src/engine.js` | ties everything together: login, index, server, mount, sync |
| `src/telegram.js` | Telegram connection (GramJS), chunked upload/download, preview cache |
| `src/webdav.js` | local WebDAV server the drive talks to |
| `src/index-store.js` | index of folders and files |
| `src/mount.js` | mounting with rclone + WinFsp (or `net use`) |
| `src/sync.js`, `src/pastas.js` | conversation sync and folders = private channels |
| `src/previas.js` | bounded load cache for icons and thumbnails |
| `src/cifra.js` | optional file encryption (password key vault, AES-256) |
| `src/chave-api.js` | reads/writes the embedded Telegram app key |
| `test/` | automated tests (`npm test`) |
| `build/` | icon generator, installer script (WinFsp), key writer, verification helpers |

Important code rule: never use `fs.*Sync` on drive letters inside the main process. It serves the
drive's files itself, and a synchronous call freezes everything. Use `fs.promises`.

## Security and privacy

- **Everyone uses their own account.** Channel, index and session stay on the machine and account
  of whoever is using it.
- **Session encrypted by Windows** (DPAPI, through Electron's `safeStorage`), with a backup copy of
  the config file. Lost the PC? End the session on your phone under Settings › Devices.
- **Optional file encryption** with your own password: not even Telegram can open the contents.
  While encryption is on, the local drive cache keeps no read copies and drops uploaded files after
  about a minute. Files still waiting to upload stay **unencrypted** in the local cache until they are
  sent: use full-disk encryption (BitLocker, FileVault or LUKS) to protect them.
- **The program never asks for your account password**, only the Telegram code or the two-step
  password if you have one.
- **No telemetry**, no third-party server in the middle: your PC talks straight to Telegram.
- **Beta:** Tele2Drive is still being tested. Do not use it as the only place for important files.
  Telegram was not designed as a backup service either: keep a copy of anything irreplaceable in
  more than one place.

## License and credits

Free to use personally and at work; see [LICENSE](LICENSE) (English) and the original
[LICENCA.txt](LICENCA.txt) (Portuguese, authoritative). Not affiliated with Telegram.

Original program **Xerife TeleDisco** © 2026 **Xerife Tech** ·
[youtube.com/@xerifetech](https://www.youtube.com/@xerifetech) ·
[github.com/XerifeTech-code/xerife-teledisco](https://github.com/XerifeTech-code/xerife-teledisco)

English fork and rebrand: **dimzfrantic**.

Built with [Electron](https://www.electronjs.org/), [GramJS](https://github.com/gram-js/gramjs)
(MIT), [rclone](https://rclone.org/) (MIT) and [WinFsp](https://winfsp.dev/) (GPLv3 with FLOSS
exception; see `vendor/LICENSE-winfsp.txt`).
