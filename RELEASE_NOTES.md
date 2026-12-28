### TeleDrive

- Manage your transfers: pause, resume or cancel each upload and download, or pause everything at once from the app or the tray. The list shows speed, time left and recent uploads. Pauses last until you resume or quit TeleDrive.
- Choose your connection: add several proxies, test them together with the direct connection, see how fast each one answers, then pick one. New installs ask before sign-in; later it is under Settings > Connection.
- Fixed the local file list being replaced by an empty one when the app was closed before signing in. A list already emptied this way is restored from Telegram at the next sign-in.
- TeleDrive now removes the small temporary settings folder that a crash could leave behind.
- Uploaded files no longer stay in the cache folder. The local copy is removed within about a minute after the upload. You can turn this off under Settings > Uploads.
- Thousands of small files: uploads are published in groups of up to 10, and deleting no longer waits for Telegram once per file. In our simulated test uploads were about 3 to 5 times faster and deletes finished almost at once.
- Smarter downloads: TeleDrive times the Telegram servers that hold your file, uses the fastest one and switches if it slows down.
- New Settings screen with separate sections, and a Storage & cache page that shows the space used and clears it. Files still waiting to upload are never deleted.
- Setup now removes old copies: other install folders, the old Tele2Drive name, dead shortcuts and leftover update files. Your sign-in, settings and files are kept.
- The index is now saved while files keep coming, not only when the drive goes quiet.
- Tele2Drive is now TeleDrive. Your existing sign-in, settings and upload cache are carried forward.
- Fixed in-app updates on Windows failing with "Invalid package" while saving the recovery copy. Builds 0.11.2 and 0.11.3 build 10 need this one installed manually once.
- New TeleDrive logo for the app, installer and taskbar.
- Transfers now read Uploading and Downloading.
- Switch between light, dark and system appearance from the top bar. Each theme uses a simple three-color palette.
- Open the dedicated Updates screen to see the installed build, download progress, verification results and release notes. Updates are also available before Telegram sign-in.
- App and release links point to the standalone TeleDrive repository and website.
- macOS detects missing or incompatible macFUSE kernel extensions before mounting and provides update instructions when FUSE fails.
- Updated the bundled rclone to 1.76.1.
- Reduced memory copying during Telegram downloads.

### Updating your build

- Choose Check for updates to download and verify the release package for your platform, then choose Install Update when you are ready.
- If your installed Tele2Drive Public 0.11.1 still checks the parent repository, install a package from sarthakkaushik927/Tele2Drive once to switch update sources.
