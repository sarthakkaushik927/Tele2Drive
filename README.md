# TeleDrive — Mount Telegram as a Drive on Windows

TeleDrive is a Telegram drive for Windows 10 and 11. Mount a drive letter in File Explorer to browse and copy files stored in a private Telegram channel on your own account. It supports large-file uploads and optional file encryption. macOS and Linux builds are experimental. For important files, keep a separate copy while TeleDrive is in beta.

[TeleDrive website](https://sarthakkaushik927.github.io/Tele2Drive/)

<a id="download-tele2drive-public"></a>

## Download the Telegram drive app

| Platform | Latest package | Requirements |
| --- | --- | --- |
| Windows 10/11 x64 | [Download the Windows installer](../../releases/latest/download/Tele2Drive-Public-Setup.exe) | WinFsp ships with setup and may require administrator approval. The Windows fallback without WinFsp is limited to 50 MB per file. |
| macOS Intel and Apple silicon (experimental) | [Download the macOS DMG](../../releases/latest/download/Tele2Drive-Public-macOS.dmg) | [macFUSE](https://macfuse.io) compatible with your macOS version, with its kernel extension installed and authorized. Current releases lack Developer ID signing and notarization, so Gatekeeper may block them. |
| Linux x64 (experimental) | [Download the Linux AppImage](../../releases/latest/download/Tele2Drive-Public-Linux.AppImage) | FUSE 3 for the drive mount, plus the AppImage runtime's FUSE support. On Ubuntu this typically means `fuse3` and `libfuse2` (22.04) or `libfuse2t64` (24.04). Make the AppImage executable and run it as your user. |

Windows WinFsp tests exercised mounted reads, writes, immediate rename, unmount, and a 2051 MiB copy reconstructed byte-for-byte using simulated Telegram storage. The macOS and Linux packages build in CI, and real-device FUSE mount and Telegram transfer verification remains pending. See [development status](docs/STATUS.md) for the test record.

On macOS and Linux the mount point is `~/Tele2Drive`. The directory must be empty before mounting. On Linux, consult your distribution's documentation if its user namespace policy blocks Electron's sandbox.

<a id="telegram-app-key-and-sign-in"></a>

## Set up a Telegram API ID and API hash

1. Sign in at [my.telegram.org](https://my.telegram.org) and open **API development tools**.
2. Register an app and copy your numeric `api_id` and private `api_hash` into TeleDrive's first-run form. Later, edit them under **Settings → Account & key**. Changing the key requires signing in again.
3. Sign in by scanning the QR code with Telegram or entering your phone number and verification code. Telegram two-step verification is also supported.

Public packages ship without an app key. Keep your API hash and Telegram session private. Credentials use the app's local encrypted configuration.

### Telegram proxy support

The first run starts with **Choose your connection**; later it is under **Settings → Connection**. Paste one or more Telegram proxy links (or type a SOCKS5 or MTProto proxy), choose **Test all** to compare them with the direct connection, then pick one. It is used for sign-in, uploads and downloads. MTProto accepts standard 16-byte and `dd` secrets. FakeTLS `ee` secrets are unsupported. The proxy logic has automated tests. Live proxy traffic remains unverified.

## Large files, write caching, and encryption

- **Large-file uploads.** Files larger than 256 MiB are split into segments and sent in 512 KiB chunks over pooled Telegram connections. A file enters the index after its segments finish uploading. Telegram limits and network conditions still affect throughput and availability.
- **Write caching.** TeleDrive stages file-manager writes locally and starts upload after a short write-back delay. This supports seeking, resizing and immediate rename. Full cache mode also caches reads. Uploaded files are removed from the cache within about a minute; turn that off under **Settings → Uploads** to keep them. **Settings → Storage & cache** shows the space used, clears it, and sets the cache location and preview cache size. Keep the source file until the app confirms the upload.
- **Optional file encryption.** Enable encryption in **Settings → Encryption** to encrypt new uploads locally before sending them to Telegram. Keep your encryption password. With the key loaded, the mounted drive uses write-only caching and ages out completed plaintext writes after about a minute. Pending writes remain plaintext on disk until upload completes. Use BitLocker, FileVault or LUKS if the local cache needs protection.
- **Transfer controls.** Pause, resume or cancel each transfer on the drive screen, or use **Pause all** there or in the tray. Paused uploads wait in the local cache. After a very long pause Telegram may have dropped the parts already sent, and the file then starts again. Cancelling an upload deletes the copy waiting on this computer. While a download is paused, the program reading that file waits.
- **Tray behavior.** Closing the window hides it while the drive and uploads continue running. Use **Quit** in the tray to unmount and exit. Cached pending writes are retained for recovery.
- **Telegram sync.** Import files from selected conversations and schedule sync from the app.

<a id="update-tele2drive"></a>

## Update TeleDrive

**One-time migration from the parent repository.** The inspected Tele2Drive Public 0.11.1 EXE still checks `dimzfrantic/Tele2Drive`. Download from the links above and install a build from `sarthakkaushik927/Tele2Drive` once, using the existing Public installation and keeping its data. The new build checks this standalone repository.

If you already installed standalone Tele2Drive Public 0.11.2, use its existing **Check for updates** button. The repository URL and release download URLs still serve those builds. The upgrade to TeleDrive uses the existing Telegram login, preferences, and upload cache.

1. Open **Updates** and choose **Check for updates**. TeleDrive downloads the matching latest GitHub release asset, shows progress and checks the published byte count and SHA-256 digest.
2. Wait for active transfers to finish, then choose **Install Update**. The replacement keeps settings and cached uploads in their existing locations.
   - **Windows NSIS:** follow the setup wizard using the existing install location and mode. TeleDrive preserves a recovery copy of the old application files in its updates folder. If setup fails, keep that folder and run the prior executable from its `previous` subfolder or restore the previous files.
   - **Linux AppImage:** a regular AppImage in a writable directory is replaced at the same path. Open it again as usual. If it fails to launch, restore the sibling file ending in `.previous-<build>` to the original filename. If the layout or permissions prevent replacement, quit and copy the verified AppImage into a writable folder yourself.
   - **macOS DMG:** quit from the tray and keep the old app in a backup location. Open the verified DMG, copy the new app to Applications or your existing installation folder, eject the DMG and launch the copied app. Keep the backup until it launches successfully. Finder may ask for administrator permission. Current builds are unsigned and unnotarized. [Apple distribution requirements](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
3. On the first launch of the updated build, **What’s New** shows the bundled release notes offline. A successful launch also triggers cleanup of the in-app download and automatic recovery copy.

## Build from source

Use Node.js 24, Corepack and the pnpm version pinned in `package.json`.

```sh
git clone https://github.com/sarthakkaushik927/Tele2Drive.git
cd Tele2Drive
corepack pnpm install --frozen-lockfile
corepack pnpm test:ci
corepack pnpm test:ui
corepack pnpm start
```

For local public packages, fetch the matching vendor binaries with `python build/fetch-vendor.py windows`, `macos` or `linux`, then run `corepack pnpm dist:public`. See [CI and releases](docs/CI.md) for packaging, release notes and verification.

## License and credits

TeleDrive is open source under the [MIT License](LICENSE), maintained by [sarthakkaushik927](https://github.com/sarthakkaushik927). It began from [Xerife TeleDisco](https://github.com/XerifeTech-code/xerife-teledisco) by Xerife Tech and its English version by dimzfrantic, and is now developed separately with its own features and releases. Relicensed under MIT with their permission (December 2026). TeleDrive has no affiliation with Telegram.
