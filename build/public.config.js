// electron-builder config for the PUBLIC build.
// Same code, but the embedded Telegram app key (src/chave-api.dat) is left out, so whoever
// installs it must paste their own api_id/api_hash in Options. Different appId/productName
// means it can live side by side with the personal build.
const pkg = require('../package.json');
const { readReleaseNotes } = require('./release-notes');
const base = pkg.build;
const ciBuild = process.env.GITHUB_ACTIONS === 'true' && /^\d+$/.test(process.env.GITHUB_RUN_NUMBER || '') && /^\d+$/.test(process.env.GITHUB_RUN_ATTEMPT || '')
  ? `${pkg.version}-ci.${process.env.GITHUB_RUN_NUMBER}.${process.env.GITHUB_RUN_ATTEMPT}` : undefined;
if (ciBuild) readReleaseNotes();

module.exports = {
  ...base,
  appId: 'com.dimzfrantic.tele2drive.public',
  // baked into the packaged package.json; main.js uses it to pick a separate data folder
  extraMetadata: { variant: 'public', ...(ciBuild ? { ciBuild } : {}) },
  productName: 'TeleDrive Public',
  extraResources: [{
    from: 'vendor',
    to: 'vendor',
    filter: ['rclone.exe', 'rclone', 'rclone-x64', 'rclone-arm64', 'winfsp.msi', 'LICENSE*'],
  }],
  mac: {
    icon: 'assets/icon-1024.png',
    category: 'public.app-category.utilities',
    target: 'dmg',
    identity: null,
    // Identical in both universal halves: per-arch prebuilds of ws helpers and the vendored
    // rclone binaries, which are already named per architecture.
    x64ArchFiles: '{**/*.node,**/rclone-x64,**/rclone-arm64}',
    artifactName: 'Tele2Drive-Public-macOS.${ext}',
  },
  linux: {
    icon: 'assets/icon.png',
    category: 'Utility',
    target: 'AppImage',
    artifactName: 'Tele2Drive-Public-Linux.${ext}',
  },
  files: [
    ...base.files,
    'RELEASE_NOTES.md',
    '!src/chave-api.dat',
  ],
  nsis: {
    ...base.nsis,
    shortcutName: 'TeleDrive Public',
    artifactName: 'Tele2Drive-Public-Setup.${ext}',
  },
  portable: {
    ...base.portable,
    artifactName: 'Tele2Drive-Public-Portable.${ext}',
  },
  directories: {
    ...base.directories,
    output: 'dist-public',
  },
};
