// Offline checks for the quit/background fixes: bounded shutdown when Telegram or the local
// server never answer, process-tree kill of the mount process, leftover rclone cleanup,
// throttled state pushes and async thumbnail bookkeeping.
import { assert, executar, sleep } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import cp, { spawn } from 'node:child_process';
import { Engine } from '../src/engine.js';
import { Mounter, killStaleRclone, runCmd, limparConfigsRclone } from '../src/mount.js';

const nunca = () => new Promise<never>(() => {});
const vivo = (pid?: number) => { assert.ok(pid); try { process.kill(pid, 0); return true; } catch (e: unknown) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
async function esperar(cond: () => boolean, ms: number) { const fim = Date.now() + ms; while (Date.now() < fim) { if (cond()) return true; await sleep(50); } return cond(); }

// A child that starts a grandchild and prints the grandchild PID, then idles.
function arvore() {
  const codigo = `
    const { spawn } = require('child_process');
    const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    console.log(g.pid);
    setInterval(() => {}, 1000);`;
  const p = spawn(process.execPath, ['-e', codigo], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return new Promise<{ proc: typeof p; neto: number }>((resolve, reject) => {
    p.once('error', reject);
    p.stdout.once('data', (d) => resolve({ proc: p, neto: Number(String(d).trim()) }));
  });
}

executar('shutdown', async () => {
  // Config folders left by a crash go away; one of a running TeleDrive and unknown contents stay.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2d-conf-'));
    const srv = net.createServer(), outro = net.createServer();
    const abrir = (s: net.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)));
    try {
      const viva = await abrir(srv), morta = await abrir(outro);
      await new Promise((r) => outro.close(r));
      const criar = (nome: string, port: number, extra?: string) => {
        fs.mkdirSync(path.join(dir, nome));
        fs.writeFileSync(path.join(dir, nome, 'rclone.conf'), `[x]\ntype = webdav\nurl = http://127.0.0.1:${port}/\nbearer_token = t\n`);
        if (extra) fs.writeFileSync(path.join(dir, nome, extra), '');
      };
      criar('tele2drive-rclone-dead', morta); criar('tele2drive-rclone-live', viva);
      criar('tele2drive-rclone-more', morta, 'other.txt'); criar('something-else', morta);
      fs.mkdirSync(path.join(dir, 'tele2drive-rclone-new'));
      assert.strictEqual(await limparConfigsRclone(dir), 1);
      assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['something-else', 'tele2drive-rclone-live', 'tele2drive-rclone-more', 'tele2drive-rclone-new']);
      console.log('OK: leftover rclone config folders');
    } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // Closing before signing in must not replace the saved index with an empty one, and an empty
  // file left by an older version is not trusted.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2d-index-'));
    try {
      const arq = path.join(dir, 'indice.json');
      const cheio = JSON.stringify({ app: 'xerife-teledisco', version: 1, rev: 7, savedAt: 1, meta: {}, nodes: [{ path: '/a.txt', type: 'file', size: 1, parts: [{ msgId: 5, size: 1 }], mtime: 1, ctime: 1 }] });
      fs.writeFileSync(arq, cheio);
      const novo = () => new Engine({ dataDir: dir, rclonePath: 'x', config: { lastBackupMsgId: 9 }, saveConfig: () => {} });
      await novo().encerrar({ prazoMs: 500 });
      assert.strictEqual(fs.readFileSync(arq, 'utf8'), cheio, 'index untouched when the app closes before signing in');
      fs.writeFileSync(arq, JSON.stringify({ app: 'xerife-teledisco', version: 1, rev: 0, savedAt: 1, meta: {}, nodes: [] }));
      const e = novo();
      let pedido: unknown = 'none';
      e.tg = { findLatestIndex: async (id: unknown) => { pedido = id; return { msgId: 9, data: JSON.parse(cheio), igual: false }; }, disconnect: async () => {} } as unknown as typeof e.tg;
      await e._loadIndex(false);
      assert.strictEqual(pedido, null, 'the copy on Telegram is requested in full');
      assert.ok(e.index.get('/a.txt'), 'index restored from Telegram');
      await e.encerrar({ prazoMs: 500 });
      assert.strictEqual(JSON.parse(fs.readFileSync(arq, 'utf8')).rev, 7);
      console.log('OK: closing before sign-in keeps the index; an empty one is restored from Telegram');
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-encerrar-'));

  // 1. runCmd always settles, killing a command that outlives its timeout.
  {
    const t0 = Date.now();
    const r = await runCmd(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], 500);
    assert.equal(r.ok, false);
    assert.ok(Date.now() - t0 < 5000, 'runCmd respects its timeout');
    console.log('OK runCmd timeout', Date.now() - t0, 'ms');
  }

  // 2. Mounter.unmount kills the whole process tree, within a bound, and removes the PID file.
  {
    const { proc, neto } = await arvore();
    const pidFile = path.join(tmp, 'rclone.pid');
    fs.writeFileSync(pidFile, JSON.stringify({ pid: proc.pid }));
    const m = new Mounter({ rclonePath: 'x', cacheDir: path.join(tmp, 'cache'), pidFile, log: () => {} });
    m.proc = proc; m.mode = 'rclone'; m.letter = 'T';
    const t0 = Date.now();
    await m.unmount();
    const dt = Date.now() - t0;
    assert.ok(dt < 15000, 'unmount bounded');
    assert.equal(m.proc, null); assert.equal(m.letter, null); assert.equal(m.mode, null);
    assert.ok(await esperar(() => !vivo(proc.pid), 3000), 'mount process killed');
    assert.ok(await esperar(() => !vivo(neto), 5000), 'grandchild killed with the tree');
    assert.ok(!fs.existsSync(pidFile), 'pid file removed');
    console.log('OK unmount kills process tree in', dt, 'ms');
  }

  // 3. killSync (used from process 'exit' handlers) takes the tree down synchronously.
  {
    const { proc, neto } = await arvore();
    const m = new Mounter({ rclonePath: 'x', cacheDir: path.join(tmp, 'cache'), pidFile: undefined, log: () => {} });
    m.proc = proc;
    m.killSync();
    assert.ok(await esperar(() => !vivo(proc.pid), 3000), 'killSync killed the process');
    if (process.platform === 'win32') assert.ok(await esperar(() => !vivo(neto), 5000), 'killSync killed the grandchild');
    else try { process.kill(neto, 'SIGKILL'); } catch {}
    console.log('OK killSync');
  }

  // 4. Leftover rclone from a crashed session is killed; other processes and dead PIDs are not.
  {
    const pidFile = path.join(tmp, 'stale.pid');
    const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    fs.writeFileSync(pidFile, JSON.stringify({ pid: p.pid }));
    const comoRclone = async () => ({ ok: true, out: process.platform === 'win32' ? '"rclone.exe","' + p.pid + '"' : '/opt/Tele2Drive/rclone-arm64\n', timedOut: false });
    const killed: number[] = [];
    assert.equal(await killStaleRclone(pidFile, { run: comoRclone, kill: async (pid) => { killed.push(pid); process.kill(pid); } }), true);
    assert.deepEqual(killed, [p.pid]);
    assert.ok(!fs.existsSync(pidFile));
    assert.ok(await esperar(() => !vivo(p.pid), 3000));

    const outro = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    fs.writeFileSync(pidFile, JSON.stringify({ pid: outro.pid }));
    const naoRclone = async () => ({ ok: true, out: process.platform === 'win32' ? '"node.exe","' + outro.pid + '"' : '/usr/local/bin/node\n', timedOut: false });
    const r = await killStaleRclone(pidFile, { run: naoRclone, kill: async () => { throw new Error('must not kill'); } });
    assert.equal(r, false); assert.ok(vivo(outro.pid), 'unrelated process (PID reused) left alone');
    outro.kill();

    fs.writeFileSync(pidFile, JSON.stringify({ pid: 2147483646 }));
    assert.equal(await killStaleRclone(pidFile, { kill: async () => { throw new Error('dead pid'); } }), false);
    assert.equal(await killStaleRclone(path.join(tmp, 'absent.pid')), false);
    console.log('OK leftover rclone cleanup');
  }

  // 5. Engine.encerrar finishes within its deadline even when every network call hangs.
  {
    const chamadas: string[] = [];
    const e = new Engine({ dataDir: path.join(tmp, 'eng1'), rclonePath: 'x', config: {}, saveConfig: () => {} });
    e.tg = {
      peer: {}, previas: null,
      findLatestIndex: () => nunca(), backupIndex: () => nunca(), deleteMessages: () => nunca(),
      disconnect: () => { chamadas.push('disconnect'); return nunca(); },
    } as unknown as NonNullable<typeof e.tg>;
    e.mounter.unmount = () => { chamadas.push('unmount'); return nunca(); };
    e.mounter.killSync = () => { chamadas.push('killSync'); };
    const fakeHttp = { closeAllConnections: () => chamadas.push('closeAll') };
    e.server = { active: new Map(), server: fakeHttp, close: () => nunca() } as unknown as NonNullable<typeof e.server>;
    e._iniciarTimers();
    e.index.changed(); // pending index change -> final backup is attempted
    assert.ok(e._backupTimer, 'backup scheduled');
    const t0 = Date.now();
    await e.encerrar({ prazoMs: 1500 });
    const dt = Date.now() - t0;
    assert.ok(dt < 4000, `encerrar bounded (took ${dt} ms)`);
    for (const c of ['unmount', 'closeAll', 'killSync', 'disconnect']) assert.ok(chamadas.includes(c), 'called ' + c);
    assert.equal(e._tBusca, null); assert.equal(e._tPastas, null); assert.equal(e._tSync, null);
    assert.equal(e._backupTimer, null);
    assert.ok(fs.existsSync(path.join(tmp, 'eng1', 'indice.json')), 'index saved locally before quitting');
    assert.strictEqual(await e.encerrar(), undefined, 'second call reuses the same shutdown');
    console.log('OK encerrar bounded in', dt, 'ms with hung Telegram/server/unmount');
  }

  // 6. A reconnect loop waiting to retry stops at once on quit.
  {
    const e = new Engine({ dataDir: path.join(tmp, 'eng2'), rclonePath: 'x', config: { apiId: '12345', apiHash: 'a'.repeat(32), session: 'x' }, saveConfig: () => {} });
    let conexoes = 0;
    e._newClient = () => { conexoes++; e.tg = { connect: () => Promise.reject(new Error('offline')), disconnect: async () => {} } as unknown as NonNullable<typeof e.tg>; };
    const r = e.resume();
    await esperar(() => conexoes === 1 && !!e._acordar, 2000);
    const t0 = Date.now();
    await e.encerrar({ prazoMs: 2000 });
    assert.equal(await r, false);
    assert.ok(Date.now() - t0 < 3000);
    await sleep(300);
    assert.equal(conexoes, 1, 'no reconnect attempts after quit');
    console.log('OK reconnect loop stops on quit');
  }

  // 7. State pushes are throttled (and slower in the background); none after quit.
  {
    let n = 0;
    const e = new Engine({ dataDir: path.join(tmp, 'eng3'), rclonePath: 'x', config: {}, saveConfig: () => {}, onState: () => { n++; } });
    await sleep(400); n = 0;
    for (let i = 0; i < 100; i++) e._emit();
    await sleep(400);
    assert.equal(n, 1, '100 emits coalesce into one push');
    // continuous activity does not starve the UI (old debounce never fired under steady load)
    n = 0;
    const fim = Date.now() + 1200;
    while (Date.now() < fim) { e._emit(); await sleep(20); }
    assert.ok(n >= 3, `steady activity still pushes (${n})`);
    e.setSegundoPlano(true);
    await sleep(300); n = 0;
    for (let i = 0; i < 50; i++) { e._emit(); await sleep(20); }
    assert.ok(n <= 1, `background pushes are rare (${n})`);
    e.setSegundoPlano(false);
    await sleep(100);
    assert.ok(n >= 1, 'returning to the foreground pushes fresh state');
    await e.encerrar({ prazoMs: 500 });
    n = 0; e._emit(); await sleep(400);
    assert.equal(n, 0, 'no pushes after quit');
    console.log('OK state push throttling');
  }

  // 8. Background polling is spaced out while hidden.
  {
    const e = new Engine({ dataDir: path.join(tmp, 'eng4'), rclonePath: 'x', config: {}, saveConfig: () => {} });
    let buscas = 0;
    e.buscarMudancas = async () => { buscas++; e._ultimaBusca = Date.now(); return false; };
    e.segundoPlano = true;
    e._ultimaBusca = Date.now() - 2 * 60 * 1000; // 2 min ago: due in the foreground, not in the background
    e._iniciarTimers();
    const tick = e._tBusca as unknown as { _onTimeout: () => void };
    tick._onTimeout();
    assert.equal(buscas, 0, 'hidden: change check waits 5 minutes');
    e.segundoPlano = false;
    tick._onTimeout();
    assert.equal(buscas, 1, 'visible: change check every minute');
    await e.encerrar({ prazoMs: 500 });
    console.log('OK background polling interval');
  }

  // 9. #13: the removed thumbnail worker's leftovers are deleted at startup; an old
  //    `miniaturas: true` setting is dropped and nothing is ever spawned for it.
  {
    const dir = path.join(tmp, 'mini'); fs.mkdirSync(dir);
    const restos = ['miniaturas.ps1', 'miniaturas-lista.txt', 'miniaturas.json', 'miniaturas.json.tmp'];
    for (const n of restos) fs.writeFileSync(path.join(dir, n), 'x');
    fs.writeFileSync(path.join(dir, 'outro.json'), '{}');
    const config = { miniaturas: true };
    const e = new Engine({ dataDir: dir, rclonePath: 'x', config, saveConfig: () => {} });
    await e._limpezaMiniaturas;
    for (const n of restos) assert.ok(!fs.existsSync(path.join(dir, n)), n + ' removed');
    assert.ok(fs.existsSync(path.join(dir, 'outro.json')), 'other data untouched');
    assert.ok(!('miniaturas' in config), 'old setting dropped');
    assert.ok(!('miniaturas' in e.state()), 'no thumbnail state');
    assert.equal('setMiniaturas' in e, false);
    await e.encerrar({ prazoMs: 500 });
    console.log('OK thumbnail worker leftovers removed');
  }

  // 10. A remount while our own rclone is alive must not treat it as a leftover and kill it.
  {
    const pidFile = path.join(tmp, 'own.pid');
    const own = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    fs.writeFileSync(pidFile, JSON.stringify({ pid: own.pid }));
    // Fails fast after the stale check: on Windows C: is always "in use"; elsewhere rclone is missing.
    const m = new Mounter({ rclonePath: path.join(tmp, 'no-rclone'), cacheDir: path.join(tmp, 'cache'), pidFile, log: () => {} });
    m.proc = own as unknown as NonNullable<typeof m.proc>;
    await assert.rejects(m.mount({ letter: process.platform === 'win32' ? 'C' : 'T', port: 1, token: 'x', userId: 1, channelId: 2, label: 'Tele2Drive', cacheSizeGB: 1, comCache: false, cifrado: false }));
    await sleep(300);
    assert.ok(vivo(own.pid), 'own live rclone not killed on remount');
    assert.ok(fs.existsSync(pidFile), 'pid file of the live rclone kept');
    own.kill();
    console.log('OK remount keeps our own live rclone');
  }

  // 11. rclone flags: I/O timeout and a free-space floor for the VFS cache.
  {
    const modPath = require.resolve('../src/mount');
    const original = cp.spawn;
    let capturados: string[] = [];
    cp.spawn = ((_cmd: string, args: string[], opts: cp.SpawnOptions) => { capturados = args; return original(process.execPath, ['-e', 'process.exit(3)'], { ...opts, env: process.env }); }) as typeof cp.spawn;
    delete require.cache[modPath];
    try {
      const { Mounter: M2 } = require('../src/mount') as typeof import('../src/mount.js');
      const m = new M2({ rclonePath: process.execPath, cacheDir: path.join(tmp, 'cache-args'), pidFile: path.join(tmp, 'args.pid'), log: () => {} });
      await assert.rejects(m._mountRclone({ letter: 'T', port: 1234, token: 'tok', label: 'Tele2Drive', cacheSizeGB: 10, comCache: false, userId: 1, channelId: 2, device: -1, cifrado: false }), /could not mount|Timed out/);
    } finally { cp.spawn = original; delete require.cache[modPath]; }
    assert.ok(capturados.length > 0, 'rclone spawn captured');
    // Has to outlast a large file waiting for its turn (src/webdav.js sends 3 at a time).
    assert.ok(capturados.includes('--timeout=2h'), 'I/O timeout 2h');
    assert.ok(capturados.includes('--vfs-cache-min-free-space=2G'), 'cache keeps 2G free');
    assert.ok(capturados.includes('--dir-cache-time=30s'));
    console.log('OK rclone flags');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
});
