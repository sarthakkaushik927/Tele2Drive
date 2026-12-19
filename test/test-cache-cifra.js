'use strict';
// #12: with file encryption the rclone cache keeps no read cache and evicts uploaded copies fast;
// the engine passes the policy to the mount and remounts (deferred during uploads) when it changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-cachecifra-'));

async function argsDoRclone(opcoes) {
  const modPath = require.resolve('../src/mount');
  const original = cp.spawn;
  let args = null;
  cp.spawn = (cmd, a, o) => { args = a; return original(process.execPath, ['-e', 'process.exit(3)'], { ...o, env: process.env }); };
  delete require.cache[modPath];
  try {
    const { Mounter } = require('../src/mount');
    const m = new Mounter({ rclonePath: process.execPath, cacheDir: path.join(tmp, 'cache') });
    await assert.rejects(m._mountRclone({ letter: 'T', port: 1, token: 't', label: 'Tele2Drive', cacheSizeGB: 10, userId: 1, channelId: 2, device: -1, ...opcoes }));
  } finally { cp.spawn = original; delete require.cache[modPath]; }
  return args;
}

(async () => {
  // 1. rclone arguments.
  {
    const a = await argsDoRclone({ comCache: true, cifrado: true });
    assert.ok(a.includes('--vfs-cache-mode=writes'), 'encrypted: no full read cache even in cache mode');
    assert.ok(a.includes('--vfs-cache-max-age=1m'), 'encrypted: clean copies evicted quickly');
    assert.ok(a.includes('--vfs-cache-poll-interval=30s'));
    const b = await argsDoRclone({ comCache: true, cifrado: false });
    assert.ok(b.includes('--vfs-cache-mode=full'));
    assert.ok(b.includes('--vfs-cache-max-age=168h'));
    assert.ok(!b.some((x) => x.startsWith('--vfs-cache-poll-interval')));
    const c = await argsDoRclone({ comCache: false, cifrado: false });
    assert.ok(c.includes('--vfs-cache-mode=writes') && c.includes('--vfs-cache-max-age=168h'));
    assert.ok(c.includes('--vfs-write-back=3s'), 'write-back delay coalesces immediate close/rename operations');
    console.log('OK rclone cache args follow encryption');
  }

  // 2. Engine passes the policy and remounts when it changes, deferring during uploads.
  {
    const { Engine } = require('../src/engine');
    const e = new Engine({ dataDir: path.join(tmp, 'eng'), rclonePath: 'x', config: {}, saveConfig: () => {} });
    const mounts = [];
    let unmounts = 0;
    e.server = { port: 1, active: new Map() };
    e.tg = { chave: null, disconnect: async () => {} };
    e.mounter.mount = async (o) => { mounts.push(o); e.mounter.mode = 'rclone'; e.mounter.letter = o.letter; e.mounter.cifrado = !!o.cifrado; return { mode: 'rclone', letter: o.letter }; };
    e.mounter.unmount = async () => { unmounts++; e.mounter.mode = null; e.mounter.letter = null; e.mounter.cifrado = null; };
    e._limparDisco = async () => {};

    await e.mount('T');
    assert.equal(mounts[0].cifrado, false, 'no key: normal cache');
    assert.equal(await e._ajustarCacheCifra(), false, 'policy unchanged: no remount');

    e.tg.chave = Buffer.alloc(32);
    e.server.active.set('u', { type: 'enviando' });
    assert.equal(await e._ajustarCacheCifra(), 'depois', 'deferred while uploading');
    assert.equal(unmounts, 0);
    assert.equal(e._remontarCifra, true);

    e.server.active.clear();
    assert.equal(await e._ajustarCacheCifra(), true, 'remounted once idle');
    assert.equal(unmounts, 1);
    assert.equal(mounts.at(-1).cifrado, true);
    assert.equal(mounts.at(-1).letter, 'T');
    assert.equal(e._remontarCifra, false);
    assert.equal(await e._ajustarCacheCifra(), false, 'stable afterwards');

    e.mounter.mode = 'netuse';
    e.tg.chave = null;
    assert.equal(await e._ajustarCacheCifra(), false, 'native mode has no rclone cache to adjust');
    await e.encerrar({ prazoMs: 500 });
    console.log('OK engine encryption cache policy and remount');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('TUDO OK');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
