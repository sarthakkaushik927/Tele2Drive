// Offline checks for the macOS/Linux FUSE helpers in src/mount.js: unmount command order,
// first-success stop, prerequisite messages, and stale-mount recovery (simulated on any OS by
// loading mount.js as if on Linux with stubbed fs/child_process).
import { assert, executar } from './helpers.js';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import cp from 'node:child_process';
import { fuseUnmountCommands, forceUnmount, fuseProblem, rcloneMountError, descendants } from '../src/mount.js';

executar('FUSE', async () => {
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
    const calls: string[] = [];
    const run = async (cmd: string) => { calls.push(cmd); return { ok: cmd === 'fusermount', out: '', timedOut: false }; };
    assert.equal(await forceUnmount('/m', { run, platform: 'linux' }), true);
    assert.deepEqual(calls, ['fusermount3', 'fusermount']);
    const calls2: string[] = [];
    assert.equal(await forceUnmount('/m', { run: async (c: string) => { calls2.push(c); return { ok: false, out: '', timedOut: false }; }, platform: 'darwin' }), false);
    assert.deepEqual(calls2, ['umount', 'diskutil']);
    console.log('OK forceUnmount stops at first success');
  }

  // 3. Prerequisite messages.
  {
    const none = async () => false;
    assert.match(await fuseProblem({ platform: 'darwin', exists: none }) || '', /macFUSE is not installed.*system extension/);
    const bundle = '/Library/Filesystems/macfuse.fs';
    const macOS = (version: string) => async (cmd: string, args: string[]) => {
      assert.equal(cmd, '/usr/bin/sw_vers');
      assert.deepEqual(args, ['-productVersion']);
      return { ok: true, out: version + '\n', timedOut: false };
    };
    const installed = (release: string) => async (p: string) => p === bundle || p === `${bundle}/Contents/Extensions/${release}/macfuse.kext`;
    const options = { platform: 'darwin' as const, libraryPath: '' };
    assert.equal(await fuseProblem({ ...options, exists: installed('26'), run: macOS('26.2') }), null);
    assert.match(await fuseProblem({ ...options, exists: installed('15'), run: macOS('26.2') }) || '', /kernel extension for macOS 26\.2 is missing.*macfuse\.io/);
    assert.equal(await fuseProblem({ ...options, exists: installed('27'), run: macOS('27.1') }), null, 'new macOS releases do not need a hard-coded mapping');
    assert.equal(await fuseProblem({ ...options, exists: installed('10.15'), run: macOS('10.15.7') }), null);
    assert.equal(await fuseProblem({ ...options, exists: installed('15'), run: async () => ({ ok: false, out: '', timedOut: true }) }), null, 'unknown macOS version defers to rclone');
    assert.equal(await fuseProblem({ ...options, exists: async (p) => p === bundle || p.endsWith('libfuse-t.dylib'), run: macOS('26.2') }), null, 'dual FUSE installations defer to rclone');
    assert.equal(await fuseProblem({ ...options, libraryPath: '/custom/libfuse.dylib', exists: installed('15'), run: macOS('26.2') }), null, 'custom FUSE installation');
    assert.equal(await fuseProblem({ platform: 'darwin', exists: async (p) => p.endsWith('libfuse-t.dylib') }), null, 'FUSE-T accepted');
    assert.match(await fuseProblem({ platform: 'linux', exists: none, envPath: '/usr/bin:/bin' }) || '', /fuse3/);
    assert.equal(await fuseProblem({ platform: 'linux', exists: async (p) => p === '/opt/x/fusermount3', envPath: '/opt/x' }), null, 'found on PATH');
    assert.equal(await fuseProblem({ platform: 'linux', exists: async (p) => p === '/bin/fusermount', envPath: '' }), null, 'fallback dirs without PATH');
    assert.equal(await fuseProblem({ platform: 'win32', exists: none }), null);
    console.log('OK fuseProblem messages');
  }

  // rclone's generic startup failure from an incompatible macFUSE install remains
  // visible alongside macOS-specific instructions, including when no preflight was possible.
  {
    const failure = 'Fatal error: failed to mount FUSE fs: mount stopped before calling Init: mount failed';
    assert.match(rcloneMountError(failure, 'darwin'), /mount stopped before calling Init.*\n.*macfuse\.io/);
    assert.equal(rcloneMountError(failure, 'linux'), `rclone could not mount: ${failure}`);
    assert.equal(rcloneMountError('unknown flag', 'darwin'), 'rclone could not mount: unknown flag');
    console.log('OK macOS FUSE mount error guidance');
  }

  // 4. Stale-mount recovery, with mount.js loaded as on Linux.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-fuse-'));
  const rclone = path.join(home, 'rclone'); fs.writeFileSync(rclone, '');
  const target = path.join(home, 'Tele2Drive');
  const modPath = require.resolve('../src/mount');
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  assert.ok(realPlatform);
  const orig = { homedir: os.homedir, execFile: cp.execFile, p: { ...fs.promises } };
  const P = fs.promises;
  let estado: 'stale' | 'enotconn' | 'ok' | 'stuck';
  const cmds: string[] = [];
  try {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    os.homedir = () => home;
    cp.execFile = ((cmd: string, _args: string[], _o: unknown, cb: (error: Error | null, stdout: string, stderr: string) => void) => {
      cmds.push(cmd);
      const ok = cmd === 'fusermount3' && estado !== 'stuck';
      if (ok) estado = 'ok';
      setImmediate(() => cb(ok ? null : Object.assign(new Error('fail'), { code: 1 }), '', ''));
      return { on() {} };
    }) as unknown as typeof cp.execFile;
    P.access = async (p) => { if (!String(p).endsWith('fusermount3')) throw Object.assign(new Error('no'), { code: 'ENOENT' }); };
    P.mkdir = (async () => {}) as typeof P.mkdir;
    P.lstat = (async (p: fs.PathLike) => {
      if (p !== target) return orig.p.lstat(p);
      if (estado === 'enotconn') throw Object.assign(new Error('Transport endpoint is not connected'), { code: 'ENOTCONN' });
      return { dev: estado === 'ok' ? 1 : 99, isDirectory: () => true };
    }) as typeof P.lstat;
    P.stat = (async (p: fs.PathLike) => (p === home ? { dev: 1 } : p === target ? { dev: estado === 'ok' ? 1 : 99 } : orig.p.stat(p))) as typeof P.stat;
    P.readdir = (async (p: fs.PathLike) => (p === target ? [] : orig.p.readdir(p))) as typeof P.readdir;
    delete require.cache[modPath];
    // Reload the CommonJS module after the platform and filesystem mocks have been installed.
    const { Mounter } = require('../src/mount') as typeof import('../src/mount.js');
    const options = { letter: 'T', port: 1, token: 'test', label: 'Tele2Drive', cacheSizeGB: 1, comCache: false, userId: '1', channelId: '2', cifrado: false };
    let device: number | undefined;
    const mk = () => {
      const m = new Mounter({ rclonePath: rclone, cacheDir: path.join(home, 'cache'), log: () => {}, pidFile: undefined });
      m._mountRclone = async (o) => { device = o.device; return { mode: 'rclone', letter: o.letter }; };
      return m;
    };

    estado = 'stale'; cmds.length = 0;
    assert.deepEqual(await mk().mount(options), { mode: 'rclone', letter: 'T' }, 'stale mount (other device) detached, then mounted');
    assert.equal(device, 1);
    assert.deepEqual(cmds, ['fusermount3']);

    estado = 'enotconn'; cmds.length = 0;
    assert.deepEqual(await mk().mount(options), { mode: 'rclone', letter: 'T' }, 'ENOTCONN mount detached, then mounted');
    assert.equal(device, 1);
    assert.deepEqual(cmds, ['fusermount3']);

    estado = 'stuck'; cmds.length = 0;
    await assert.rejects(mk().mount(options), /already mounted/);
    assert.deepEqual(cmds, ['fusermount3', 'fusermount', 'umount'], 'all detach commands tried');

    estado = 'ok'; cmds.length = 0;
    await mk().mount(options);
    assert.deepEqual(cmds, [], 'healthy folder: no unmount commands');

    // unmount(): a killed rclone that left the mount attached is detached.
    estado = 'stale'; cmds.length = 0;
    const m = mk();
    const exited = { pid: 0, exitCode: 0, signalCode: null, once() {} } as unknown as NonNullable<typeof m.proc>;
    m.proc = exited; // already exited
    m.mode = 'rclone'; m.letter = 'T';
    await m.unmount();
    assert.deepEqual(cmds, ['fusermount3'], 'leftover mount detached on unmount');
    estado = 'ok'; cmds.length = 0;
    m.proc = exited;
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
    const ps = '    1     0\n   10     1\n   11    10\n   12    11\n   13     1\n   14    10\n  garbage\n';
    assert.deepStrictEqual(descendants(10, ps), [11, 14, 12]);
    assert.deepStrictEqual(descendants(13, ps), []);
    assert.deepStrictEqual(descendants(10, ''), []);
    console.log('OK process tree collection');
  }

});
