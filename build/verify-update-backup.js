// Copies an install folder that holds a real app.asar the way the Windows updater does, inside
// Electron's Node (where fs treats *.asar as folders). Plain-Node tests cannot catch the
// "Invalid package" failure that broke the recovery copy in 0.11.2.
// Run: node build/verify-update-backup.js
'use strict';
const { spawnSync } = require('node:child_process');

if (!process.versions.electron) {
  const r = spawnSync(require('electron'), [__filename], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  process.exit(r.status ?? 1);
}

const assert = require('node:assert/strict');
const fs = require('original-fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { guardarInstalacaoWindows } = require('../src/atualizacao.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teledrive-backup-'));
  try {
    const src = path.join(root, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'package.json'), '{"name":"probe"}');
    const installed = path.join(root, 'installed');
    fs.mkdirSync(path.join(installed, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(installed, 'TeleDrive.exe'), 'exe');
    await asar.createPackage(src, path.join(installed, 'resources', 'app.asar'));
    const recovery = path.join(root, 'updates', 'previous');
    fs.mkdirSync(path.dirname(recovery));
    await guardarInstalacaoWindows(installed, recovery);
    const a = fs.readFileSync(path.join(installed, 'resources', 'app.asar'));
    const b = fs.readFileSync(path.join(recovery, 'resources', 'app.asar'));
    assert.ok(a.equals(b), 'app.asar copied byte for byte');
    assert.equal(fs.readFileSync(path.join(recovery, 'TeleDrive.exe'), 'utf8'), 'exe');
    console.log('OK: Windows recovery copy includes app.asar under Electron');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
