// #12: with file encryption the rclone cache keeps no read cache and evicts uploaded copies fast;
// the engine passes the policy to the mount and remounts (deferred during uploads) when it changes.
import { assert, executar } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-cachecifra-'));

async function argsDoRclone(opcoes: { comCache: boolean; cifrado: boolean; apagarAposEnvio?: boolean }) {
  const modPath = require.resolve('../src/mount');
  const original = cp.spawn;
  let args: string[] = [];
  cp.spawn = ((_cmd: string, a: string[], o: cp.SpawnOptions) => { args = a; return original(process.execPath, ['-e', 'process.exit(3)'], { ...o, env: process.env }); }) as typeof cp.spawn;
  delete require.cache[modPath];
  try {
    const { Mounter } = require('../src/mount') as typeof import('../src/mount.js');
    const m = new Mounter({ rclonePath: process.execPath, cacheDir: path.join(tmp, 'cache'), log: () => {}, pidFile: undefined });
    await assert.rejects(m._mountRclone({ letter: 'T', port: 1, token: 't', label: 'Tele2Drive', cacheSizeGB: 10, userId: 1, channelId: 2, device: -1, ...opcoes }));
  } finally { cp.spawn = original; delete require.cache[modPath]; }
  assert.ok(args.length > 0, 'rclone arguments captured');
  return args;
}

executar('encrypted cache', async () => {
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
    const d = await argsDoRclone({ comCache: false, cifrado: false, apagarAposEnvio: true });
    assert.ok(d.includes('--vfs-cache-max-age=30s') && d.includes('--vfs-cache-poll-interval=10s'), 'uploaded copies removed right after the upload');
    console.log('OK rclone cache args follow encryption and the delete-after-upload option');
  }

  // 2. Engine passes the policy and remounts when it changes, deferring during uploads.
  {
    const { Engine } = require('../src/engine') as typeof import('../src/engine.js');
    const e = new Engine({ dataDir: path.join(tmp, 'eng'), rclonePath: 'x', config: {}, saveConfig: () => {} });
    const mounts: Array<{ letter: string; cifrado: boolean }> = [];
    let unmounts = 0;
    const server = { port: 1, active: new Map<string, {type: string}>() };
    const telegram: { chave: Buffer | null; disconnect: () => Promise<void> } = { chave: null, disconnect: async () => {} };
    e.server = server as unknown as NonNullable<typeof e.server>;
    e.tg = telegram as unknown as NonNullable<typeof e.tg>;
    e.mounter.mount = async (o) => { mounts.push({ letter: o.letter, cifrado: !!o.cifrado }); e.mounter.mode = 'rclone'; e.mounter.letter = o.letter; e.mounter.cifrado = !!o.cifrado; return { mode: 'rclone', letter: o.letter }; };
    e.mounter.unmount = async () => { unmounts++; e.mounter.mode = null; e.mounter.letter = null; e.mounter.cifrado = null; };
    e._limparDisco = async () => {};

    await e.mount('T');
    assert.equal(mounts[0].cifrado, false, 'no key: normal cache');
    assert.equal(await e._ajustarCacheCifra(), false, 'policy unchanged: no remount');

    telegram.chave = Buffer.alloc(32);
    server.active.set('u', { type: 'enviando' });
    assert.equal(await e._ajustarCacheCifra(), 'depois', 'deferred while uploading');
    assert.equal(unmounts, 0);
    assert.equal(e._remontarCifra, true);

    server.active.clear();
    assert.equal(await e._ajustarCacheCifra(), true, 'remounted once idle');
    assert.equal(unmounts, 1);
    assert.equal(mounts.at(-1)?.cifrado, true);
    assert.equal(mounts.at(-1)?.letter, 'T');
    assert.equal(e._remontarCifra, false);
    assert.equal(await e._ajustarCacheCifra(), false, 'stable afterwards');

    e.mounter.mode = 'netuse';
    telegram.chave = null;
    assert.equal(await e._ajustarCacheCifra(), false, 'native mode has no rclone cache to adjust');
    await e.encerrar({ prazoMs: 500 });
    console.log('OK engine encryption cache policy and remount');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
});
