'use strict';
// Offline checks for the macOS/Linux FUSE helpers in src/mount.js: unmount command order,
// first-success stop, prerequisite messages, and stale-mount recovery (simulated on any OS by
// loading mount.js as if on Linux with stubbed fs/child_process).
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const cp = require('node:child_process');
const { fuseUnmountCommands, forceUnmount, fuseProblem } = require('../src/mount');

(async () => {
  // 1. Command order per platform: gentle first, lazy/forced detach as fallback.
  assert.deepEqual(fuseUnmountCommands('/h/Tele2Drive', 'linux'), [
    ['fusermount3', ['-uz', '/h/Tele2Drive']], ['fusermount', ['-uz', '/h/Tele2Drive']], ['umount', ['-l', '/h/Tele2Drive']],
  ]);
  assert.deepEqual(fuseUnmountCommands('/h/Tele2Drive', 'darwin'), [
    ['umount', ['/h/Tele2Drive']], ['diskutil', ['unmount', 'force', '/h/Tele2Drive']],
  ]);
  console.log('OK unmount command order');

  // 2. forceUnmount stops at the first command that works; false when none does.
  {
    const calls = [];
    const run = async (cmd) => { calls.push(cmd); return { ok: cmd === 'fusermount' }; };
    assert.equal(await forceUnmount('/m', { run, platform: 'linux' }), true);
    assert.deepEqual(calls, ['fusermount3', 'fusermount']);
    const calls2 = [];
    assert.equal(await forceUnmount('/m', { run: async (c) => { calls2.push(c); return { ok: false }; }, platform: 'darwin' }), false);
    assert.deepEqual(calls2, ['umount', 'diskutil']);
    console.log('OK forceUnmount stops at first success');
  }

  // 3. Prerequisite messages.
  {
    const none = async () => false;
    assert.match(await fuseProblem({ platform: 'darwin', exists: none }), /macFUSE is not installed.*system extension/);
    assert.equal(await fuseProblem({ platform: 'darwin', exists: async (p) => p === '/Library/Filesystems/macfuse.fs' }), null);
    assert.equal(await fuseProblem({ platform: 'darwin', exists: async (p) => p.endsWith('libfuse-t.dylib') }), null, 'FUSE-T accepted');
    assert.match(await fuseProblem({ platform: 'linux', exists: none, envPath: '/usr/bin:/bin' }), /fuse3/);
    assert.equal(await fuseProblem({ platform: 'linux', exists: async (p) => p === '/opt/x/fusermount3', envPath: '/opt/x' }), null, 'found on PATH');
    assert.equal(await fuseProblem({ platform: 'linux', exists: async (p) => p === '/bin/fusermount', envPath: '' }), null, 'fallback dirs without PATH');
    assert.equal(await fuseProblem({ platform: 'win32', exists: none }), null);
    console.log('OK fuseProblem messages');
  }

  // 4. Stale-mount recovery, with mount.js loaded as on Linux.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-fuse-'));
  const rclone = path.join(home, 'rclone'); fs.writeFileSync(rclone, '');
  const target = path.join(home, 'Tele2Drive');
  const modPath = require.resolve('../src/mount');
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const orig = { homedir: os.homedir, execFile: cp.execFile, p: { ...fs.promises } };
  const P = fs.promises;
  let estado; // 'stale' | 'enotconn' | 'ok' | 'stuck'
  const cmds = [];
  try {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    os.homedir = () => home;
    cp.execFile = (cmd, args, _o, cb) => {
      cmds.push(cmd);
      const ok = cmd === 'fusermount3' && estado !== 'stuck';
      if (ok) estado = 'ok';
      setImmediate(() => cb(ok ? null : Object.assign(new Error('fail'), { code: 1 }), '', ''));
      return { on() {} };
    };
    P.access = async (p) => { if (!p.endsWith('fusermount3')) throw Object.assign(new Error('no'), { code: 'ENOENT' }); };
    P.mkdir = async () => {};
    P.lstat = async (p) => {
      if (p !== target) return orig.p.lstat(p);
      if (estado === 'enotconn') throw Object.assign(new Error('Transport endpoint is not connected'), { code: 'ENOTCONN' });
      return { dev: estado === 'ok' ? 1 : 99, isDirectory: () => true };
    };
    P.stat = async (p) => (p === home ? { dev: 1 } : p === target ? { dev: estado === 'ok' ? 1 : 99 } : orig.p.stat(p));
    P.readdir = async (p) => (p === target ? [] : orig.p.readdir(p));
    delete require.cache[modPath];
    const { Mounter } = require('../src/mount');
    const mk = () => {
      const m = new Mounter({ rclonePath: rclone, cacheDir: path.join(home, 'cache') });
      m._mountRclone = async (o) => ({ mounted: true, device: o.device });
      return m;
    };

    estado = 'stale'; cmds.length = 0;
    assert.deepEqual(await mk().mount({ letter: 'T' }), { mounted: true, device: 1 }, 'stale mount (other device) detached, then mounted');
    assert.deepEqual(cmds, ['fusermount3']);

    estado = 'enotconn'; cmds.length = 0;
    assert.deepEqual(await mk().mount({ letter: 'T' }), { mounted: true, device: 1 }, 'ENOTCONN mount detached, then mounted');
    assert.deepEqual(cmds, ['fusermount3']);

    estado = 'stuck'; cmds.length = 0;
    await assert.rejects(mk().mount({ letter: 'T' }), /already mounted/);
    assert.deepEqual(cmds, ['fusermount3', 'fusermount', 'umount'], 'all detach commands tried');

    estado = 'ok'; cmds.length = 0;
    await mk().mount({ letter: 'T' });
    assert.deepEqual(cmds, [], 'healthy folder: no unmount commands');

    // unmount(): a killed rclone that left the mount attached is detached.
    estado = 'stale'; cmds.length = 0;
    const m = mk();
    m.proc = { pid: 1, exitCode: 0, signalCode: null, once() {} }; // already exited
    m.mode = 'rclone'; m.letter = 'T';
    await m.unmount();
    assert.deepEqual(cmds, ['fusermount3'], 'leftover mount detached on unmount');
    estado = 'ok'; cmds.length = 0;
    m.proc = { pid: 1, exitCode: 0, signalCode: null, once() {} };
    await m.unmount();
    assert.deepEqual(cmds, [], 'clean unmount: nothing to detach');
    console.log('OK stale mount recovery (simulated Linux)');
  } finally {
    Object.defineProperty(process, 'platform', realPlatform);
    os.homedir = orig.homedir; cp.execFile = orig.execFile;
    Object.assign(P, orig.p);
    delete require.cache[modPath];
    fs.rmSync(home, { recursive: true, force: true });
  }

  // Process-tree collection used by killTree/killTreeSync on macOS and Linux.
  {
    const { descendants } = require('../src/mount');
    const ps = '    1     0\n   10     1\n   11    10\n   12    11\n   13     1\n   14    10\n  garbage\n';
    assert.deepStrictEqual(descendants(10, ps), [11, 14, 12]);
    assert.deepStrictEqual(descendants(13, ps), []);
    assert.deepStrictEqual(descendants(10, ''), []);
    console.log('OK process tree collection');
  }

  console.log('TUDO OK');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
