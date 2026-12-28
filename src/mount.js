'use strict';
// Monta o servidor WebDAV local como letra de unidade.
// Modo principal: rclone + WinFsp (rápido, com cache, sem limite de tamanho).
// Modo reserva: cliente WebDAV nativo do Windows (net use) — limite de 50 MB por arquivo.
const { spawn, execFile, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const isWindows = process.platform === 'win32';
const mountPath = (letter) => isWindows ? `${letter}:\\` : path.join(os.homedir(), 'Tele2Drive');

function cacheRemoteName(userId, channelId) {
  if (!/^\d+$/.test(String(userId)) || !/^\d+$/.test(String(channelId))) {
    throw new Error('A verified Telegram user and storage channel are required to mount the drive.');
  }
  const id = crypto.createHash('sha256').update(JSON.stringify([String(userId), String(channelId)])).digest('hex');
  return `tele2drive_${id}`;
}

function normalizeVolumeLabel(value) {
  const label = String(value ?? '').trim() || 'TeleDrive';
  if (label.length > 32 || /[\x00-\x1f\x7f\\/:*?"<>|]/.test(label)) {
    throw new Error('Drive label must be at most 32 characters and cannot contain filesystem separators or reserved characters.');
  }
  return label;
}

// state() runs on every UI refresh; cache the probe so the main process does not hit the disk
// synchronously several times a second. A fresh install is picked up within WINFSP_TTL.
const WINFSP_TTL = 15000;
let winfspCache = null;
function winfspInstalled({ fresh = false } = {}) {
  if (!isWindows) return false;
  if (!fresh && winfspCache && Date.now() - winfspCache.at < WINFSP_TTL) return winfspCache.ok;
  const candidates = [
    'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll',
    'C:\\Program Files\\WinFsp\\bin\\winfsp-x64.dll',
  ];
  const ok = candidates.some((p) => fs.existsSync(p));
  winfspCache = { ok, at: Date.now() };
  return ok;
}

/** Commands that detach a FUSE mount, tried in order (macOS/Linux). Lazy so a busy mount still goes. */
function fuseUnmountCommands(target, platform = process.platform) {
  if (platform === 'darwin') return [['umount', [target]], ['diskutil', ['unmount', 'force', target]]];
  return [['fusermount3', ['-uz', target]], ['fusermount', ['-uz', target]], ['umount', ['-l', target]]];
}

/** Detaches a FUSE mount left by a killed or crashed rclone. Returns true when a command succeeded. */
async function forceUnmount(target, { run = runCmd, platform = process.platform } = {}) {
  for (const [cmd, args] of fuseUnmountCommands(target, platform)) {
    const r = await run(cmd, args, 10000);
    if (r.ok) return true;
  }
  return false;
}

/** Missing or incompatible FUSE prerequisite on macOS/Linux, or null when no issue is detected. */
// `which` is not installed on every distribution (minimal Fedora/Arch images), so the helper
// binaries are looked up on PATH directly.
async function fuseProblem({ platform = process.platform, exists = (p) => fs.promises.access(p).then(() => true, () => false), envPath = process.env.PATH || '', libraryPath = process.env.CGOFUSE_LIBFUSE_PATH, run = runCmd } = {}) {
  if (platform === 'darwin') {
    const bundle = '/Library/Filesystems/macfuse.fs';
    if (await exists(bundle)) {
      // macFUSE ships a kernel extension per macOS major version. Check the installed
      // bundle rather than hard-coding a macFUSE release for each OS version.
      // https://github.com/macfuse/macfuse/wiki/Getting-Started
      // Leave alternate FUSE-T or custom library installations to rclone to resolve.
      if (!libraryPath && !(await exists('/usr/local/lib/libfuse-t.dylib'))) {
        const version = await run('/usr/bin/sw_vers', ['-productVersion'], 3000);
        const match = /^(\d+)(?:\.(\d+))?(?:\.\d+)*$/.exec(version.out.trim());
        if (version.ok && match && (match[1] !== '10' || match[2])) {
          const release = match[1] === '10' ? `10.${match[2]}` : match[1];
          if (!(await exists(`${bundle}/Contents/Extensions/${release}/macfuse.kext`))) {
            return `macFUSE's kernel extension for macOS ${version.out.trim()} is missing. Install or update macFUSE at https://macfuse.io, authorize its kernel extension, and restart your Mac before mounting again.`;
          }
        }
      }
      return null;
    }
    for (const p of ['/usr/local/lib/libfuse.2.dylib', '/usr/local/lib/libfuse-t.dylib']) if (await exists(p)) return null;
    return 'macFUSE is not installed. Install it from https://macfuse.github.io, allow its system extension, then mount again.';
  }
  if (platform === 'linux') {
    const dirs = [...new Set([...envPath.split(':').filter(Boolean), '/usr/bin', '/bin', '/usr/local/bin', '/usr/sbin', '/sbin'])];
    for (const cmd of ['fusermount3', 'fusermount']) for (const d of dirs) if (await exists(path.posix.join(d, cmd))) return null;
    return 'FUSE is not installed. Install the fuse3 package (for example: sudo apt install fuse3), then mount again.';
  }
  return null;
}

function rcloneMountError(lastErr, platform = process.platform) {
  const message = 'rclone could not mount: ' + lastErr;
  if (platform === 'darwin' && /failed to mount FUSE fs|mount stopped before calling Init|unsupported macOS version|cannot find FUSE/i.test(lastErr)) {
    return message + '\nCheck that your FUSE driver supports your macOS version. If you use macFUSE, install a compatible version from https://macfuse.io and authorize its kernel extension.';
  }
  return message;
}

/** Runs a short helper command and always settles, killing it after `ms`. */
function runCmd(cmd, args, ms = 10000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(cmd, args, { windowsHide: true, timeout: ms, killSignal: 'SIGKILL' }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout) + String(stderr), timedOut: !!(err && err.killed) }));
    } catch (err) { resolve({ ok: false, out: err.message, timedOut: false }); return; }
    if (child && child.on) child.on('error', () => {});
  });
}

const processAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * Kills a process and its whole tree. On Windows child.kill() is TerminateProcess on that one
 * PID only, so taskkill /T is used; elsewhere SIGTERM, then SIGKILL after `graceMs`.
 * Always settles within roughly graceMs + 10 s.
 */
async function killTree(pid, { graceMs = 5000, run = runCmd } = {}) {
  if (!pid) return;
  if (isWindows) {
    await run('taskkill', ['/PID', String(pid), '/T', '/F'], 10000);
    return;
  }
  // A signal to one PID does not reach its children: collect the whole tree first.
  const r = await run('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], 10000);
  const tree = [pid, ...descendants(pid, r.ok ? r.out : '')];
  for (const p of tree) { try { process.kill(p, 'SIGTERM'); } catch {} }
  const end = Date.now() + graceMs;
  while (Date.now() < end) { if (!tree.some(processAlive)) return; await sleep(100); }
  for (const p of tree) { try { process.kill(p, 'SIGKILL'); } catch {} }
}

/** PIDs below `root` in `ps -A -o pid= -o ppid=` output, children before grandchildren. */
function descendants(root, psOutput) {
  const kids = new Map();
  for (const line of String(psOutput).split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid || !Number.isInteger(ppid)) continue;
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const out = [], queue = [root], seen = new Set([root]);
  while (queue.length) {
    for (const c of kids.get(queue.shift()) || []) if (!seen.has(c)) { seen.add(c); out.push(c); queue.push(c); }
  }
  return out;
}

/** Synchronous last-resort kill for process 'exit' handlers (no event loop left). */
function killTreeSync(pid) {
  if (!pid) return;
  try {
    if (isWindows) { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }); return; }
    const r = spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { timeout: 5000, encoding: 'utf8' });
    for (const p of [pid, ...descendants(pid, r.stdout || '')]) { try { process.kill(p, 'SIGKILL'); } catch {} }
  } catch {}
}

/**
 * rclone left behind by a crashed or force-closed Tele2Drive keeps the old drive letter mounted
 * while its WebDAV backend is gone, so every Explorer access to that drive blocks on retries.
 * The PID of each rclone we start is recorded; on the next mount (or app start) it is killed if
 * it is still an rclone process.
 */
async function killStaleRclone(pidFile, { run = runCmd, kill = killTree, log = () => {} } = {}) {
  if (!pidFile) return false;
  let rec;
  try { rec = JSON.parse(await fs.promises.readFile(pidFile, 'utf8')); } catch { return false; }
  const pid = Number(rec && rec.pid);
  let killed = false;
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && processAlive(pid)) {
    const r = isWindows
      ? await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], 10000)
      : await run('ps', ['-p', String(pid), '-o', 'comm='], 10000);
    const executable = isWindows ? /^"([^"]+)"/.exec(r.out.trim())?.[1] : path.basename(r.out.trim());
    const isRclone = r.ok && /^rclone(?:-x64|-arm64)?(?:\.exe)?$/i.test(executable || '');
    if (isRclone) { log('Stopping a leftover rclone process from a previous session (PID ' + pid + ').'); await kill(pid); killed = true; }
  }
  await fs.promises.rm(pidFile, { force: true }).catch(() => {});
  return killed;
}

// IMPORTANTE: nunca usar fs.*Sync em letras de unidade — este mesmo processo serve
// os arquivos da unidade montada e uma chamada síncrona trava tudo (deadlock).
const driveExists = (L) => new Promise((resolve) => {
  let done = false;
  const finish = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
  const t = setTimeout(() => finish(true), 3000); // sem resposta = considera ocupada
  fs.promises.access(`${L}:\\`).then(() => finish(true), (e) => finish(e.code !== 'ENOENT'));
});

async function freeLetters(skip) {
  if (!isWindows) return skip ? [] : ['T'];
  const letters = [];
  for (let c = 68; c <= 90; c++) letters.push(String.fromCharCode(c));
  const used = await Promise.all(letters.map((L) => (L === skip ? true : driveExists(L))));
  return letters.filter((L, i) => !used[i]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * O rclone cria uma pasta de cache por montagem (o endereço muda a cada vez), e as antigas nunca eram
 * reaproveitadas: em versões anteriores isso enchia o disco C:. Apaga as pastas antigas que não têm
 * nenhum envio pendente ("Dirty"). Devolve {apagados, bytes, mantidas}.
 */
async function limparCacheAntigo(cacheDir, manter) {
  const fsp = fs.promises;
  const r = { apagados: 0, bytes: 0, mantidas: 0 };
  const meta = path.join(cacheDir, 'vfsMeta'), dados = path.join(cacheDir, 'vfs');
  let pastas = [];
  try { pastas = await fsp.readdir(dados); } catch { return r; }
  const inspect = async (dataRoot, metaRoot) => {
    let bytes = 0;
    try {
      for (const e of await fsp.readdir(dataRoot, { withFileTypes: true, recursive: true })) {
        if (e.isDirectory()) continue;
        if (!e.isFile()) return null;
        const file = path.join(e.parentPath || e.path, e.name);
        const metadata = path.join(metaRoot, path.relative(dataRoot, file));
        const state = JSON.parse(await fsp.readFile(metadata, 'utf8'));
        // Missing, invalid or dirty metadata is not proof of a successful upload.
        // Preserve the cached file so it remains recoverable.
        if (state.Dirty !== false) return null;
        bytes += (await fsp.stat(file)).size;
      }
      return bytes;
    } catch { return null; }
  };
  for (const p of pastas) {
    if (manter && p === manter) continue;
    const bytes = await inspect(path.join(dados, p), path.join(meta, p));
    if (bytes === null) { r.mantidas++; continue; }
    try { await fsp.rm(path.join(dados, p), { recursive: true, force: true }); }
    catch { r.mantidas++; continue; }
    r.bytes += bytes;
    await fsp.rm(path.join(meta, p), { recursive: true, force: true }).catch(() => {});
    r.apagados++;
  }
  return r;
}

const PREFIXO_CONFIG = 'tele2drive-rclone-';
const portaAberta = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port });
  const fim = (v) => { s.destroy(); resolve(v); };
  s.setTimeout(2000, () => fim(true)); // no answer proves nothing: keep the folder
  s.once('connect', () => fim(true));
  s.once('error', (e) => fim(e.code !== 'ECONNREFUSED'));
});

/**
 * Deletes the private rclone config folders that a crash or a forced kill left in the temp folder.
 * One whose local server still answers belongs to another running TeleDrive and is kept.
 * Returns how many were deleted.
 */
async function limparConfigsRclone(dir = os.tmpdir()) {
  let n = 0;
  for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !e.name.startsWith(PREFIXO_CONFIG)) continue;
    const pasta = path.join(dir, e.name);
    try {
      if ((await fs.promises.readdir(pasta)).join() !== 'rclone.conf') continue;
      const m = /^url = http:\/\/127\.0\.0\.1:(\d{1,5})\/$/m.exec(await fs.promises.readFile(path.join(pasta, 'rclone.conf'), 'utf8'));
      if (!m || Number(m[1]) > 65535 || await portaAberta(Number(m[1]))) continue;
      await fs.promises.rm(pasta, { recursive: true, force: true });
      n++;
    } catch {}
  }
  return n;
}

class Mounter {
  constructor({ rclonePath, cacheDir, log, pidFile }) {
    this.rclonePath = rclonePath;
    this.cacheDir = cacheDir;
    this.pidFile = pidFile || null;
    this.log = log || (() => {});
    this.proc = null;
    this.mode = null;
    this.letter = null;
    this.cacheRemoteName = null;
  }

  hasRclone() { return fs.existsSync(this.rclonePath); }

  async mount({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId, cifrado, apagarAposEnvio = false }) {
    letter = String(letter || 'T').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) || 'T';
    // Never mistake our own running rclone (a remount without unmount) for a leftover.
    if (!this.proc) await killStaleRclone(this.pidFile, { log: this.log });
    if (!isWindows) {
      if (!this.hasRclone()) throw new Error('The bundled rclone binary is missing.');
      const problem = await fuseProblem();
      if (problem) throw new Error(problem);
      const target = mountPath(letter);
      // A crashed rclone leaves a dead FUSE mount (ENOTCONN on access, or a different device
      // than its parent). Detach it once instead of failing every mount until reboot.
      const inspect = async () => {
        await fs.promises.mkdir(target, { recursive: true });
        const st = await fs.promises.lstat(target);
        const parentDev = (await fs.promises.stat(path.dirname(target))).dev;
        return { st, stale: st.dev !== parentDev, entries: st.dev !== parentDev ? [] : await fs.promises.readdir(target) };
      };
      let info;
      try { info = await inspect(); } catch (e) {
        if (!['ENOTCONN', 'EIO', 'EEXIST'].includes(e.code)) throw e;
        info = { stale: true };
      }
      if (info.stale) {
        this.log(`Detaching a stale mount at ${target}.`);
        await forceUnmount(target);
        info = await inspect().catch(() => ({ stale: true }));
        if (info.stale) throw new Error(`Mount folder is already mounted: ${target}`);
      }
      const stat = info.st;
      if (!stat.isDirectory() || info.entries.length) {
        throw new Error(`Mount folder must be an empty directory: ${target}`);
      }
      return this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId, cifrado, apagarAposEnvio, device: stat.dev });
    }
    if (await driveExists(letter)) throw new Error(`Drive ${letter}: is already in use. Pick another one.`);
    const winfsp = winfspInstalled({ fresh: true });
    if (this.hasRclone() && winfsp) return this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId, cifrado, apagarAposEnvio });
    if (!winfsp) this.log('WinFsp not found — using the native Windows mode (50 MB limit per file).');
    return this._mountNetUse({ letter, port });
  }

  async _mountRclone({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId, cifrado, apagarAposEnvio = false, device }) {
    const target = mountPath(letter);
    label = normalizeVolumeLabel(label);
    this.cacheRemoteName = cacheRemoteName(userId, channelId);
    // Async on purpose: this process also serves the WebDAV backend, so blocking fs calls here
    // stall every request rclone (and therefore Explorer) is waiting on.
    await fs.promises.mkdir(this.cacheDir, { recursive: true });
    // rclone buffers uploads in a temp folder. Without --temp-dir it uses the Windows temp
    // folder on C:, which can hold gigabytes during large copies. Keep it next to the cache.
    const tmpRclone = path.join(this.cacheDir, 'tmp');
    await fs.promises.mkdir(tmpRclone, { recursive: true });
    // Rclone hashes command-line/environment backend overrides into its VFS cache
    // name. A private named config keeps the cache stable across random HTTP ports
    // and tokens, while a different Telegram user or channel gets a different cache.
    // pacer_min_sleep: rclone's default spaces requests 10 ms apart to be kind to remote
    // servers. This one is local, and thousands of small files mean thousands of requests.
    const configDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), PREFIXO_CONFIG));
    const configPath = path.join(configDir, 'rclone.conf');
    const cleanupConfig = () => fs.promises.rm(configDir, { recursive: true, force: true }).catch(() => {});
    try {
      await fs.promises.writeFile(configPath, `[${this.cacheRemoteName}]\ntype = webdav\nurl = http://127.0.0.1:${port}/\nbearer_token = ${token}\nvendor = other\npacer_min_sleep = 1ms\n`, { mode: 0o600 });
    } catch (err) { await cleanupConfig(); throw err; }
    const args = [
      'mount', `${this.cacheRemoteName}:`, isWindows ? `${letter}:` : target,
      `--temp-dir=${tmpRclone}`,
      // Even immediate uploads need write caching: Explorer may seek or resize
      // files during a copy. With cache mode off rclone rejects those writes.
      // With file encryption on (#12) nothing read from the drive is kept as a plaintext copy
      // (no full read cache), and uploaded clean copies are evicted within about a minute.
      // rclone never evicts dirty (not yet uploaded) files, so unfinished uploads are kept.
      `--vfs-cache-mode=${comCache && !cifrado ? 'full' : 'writes'}`,
      `--vfs-cache-max-size=${cacheSizeGB || 10}G`,
      // Uploaded copies go shortly after the upload unless the user wants to keep them. 30 s is
      // longer than the index takes to be saved, so a crash cannot lose both copy and record.
      `--vfs-cache-max-age=${apagarAposEnvio ? '30s' : cifrado ? '1m' : '168h'}`,
      ...(apagarAposEnvio ? ['--vfs-cache-poll-interval=10s'] : cifrado ? ['--vfs-cache-poll-interval=30s'] : []),
      // A zero delay races Explorer's close-then-rename operations: rclone can upload
      // the old name before its VFS has applied the rename. Let metadata changes settle.
      '--vfs-write-back=3s',
      '--vfs-read-chunk-size=16M',
      '--vfs-read-chunk-size-limit=256M',
      '--buffer-size=1M', // ícones/miniaturas leem pouco: não puxar 16 MB adiantados de cada arquivo
      // Changes made through the mount invalidate rclone's directory cache themselves; the
      // short value only matters for changes from other computers. 30 s instead of 10 s cuts
      // the PROPFIND traffic Explorer's constant re-enumeration generates.
      '--dir-cache-time=30s',
      '--poll-interval=0',
      // The backend times out stuck Telegram calls itself. This has to outlast a large file that
      // waits for its turn, because the backend sends only a few large files at the same time.
      '--timeout=2h',
      // Keep large copies from filling the disk that holds the write cache.
      '--vfs-cache-min-free-space=2G',
      '--contimeout=30s',
      '--low-level-retries=20',
      // Small files are published in groups, which needs many of them on the way at once. The
      // backend limits the large ones itself (src/webdav.js).
      '--transfers=24',
      `--cache-dir=${this.cacheDir}`,
      ...(isWindows || process.platform === 'darwin' ? [`--volname=${label}`] : []),
      ...(isWindows ? ['-o', 'FileSystemName=TeleDrive'] : []),
      '--log-level=NOTICE',
      '--no-checksum',
      `--config=${configPath}`,
    ];
    this.log('Mounting with rclone at', target, comCache ? '(full disk cache)' : '(write cache, short write-back delay)');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^RCLONE_/i.test(key)));
    let proc;
    try { proc = spawn(this.rclonePath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Belt and braces: some rclone code paths use os.TempDir() instead of --temp-dir.
      env: { ...env, TMPDIR: tmpRclone, TEMP: tmpRclone, TMP: tmpRclone },
    }); } catch (err) { await cleanupConfig(); throw err; }
    proc.once('close', cleanupConfig);
    this.proc = proc;
    if (this.pidFile && proc.pid) {
      const pidFile = this.pidFile;
      fs.promises.mkdir(path.dirname(pidFile), { recursive: true })
        .then(() => fs.promises.writeFile(pidFile, JSON.stringify({ pid: proc.pid, started: Date.now() })))
        .catch(() => {});
    }
    let lastErr = '';
    const RUIDO = /is recommended for this remote|symlinks not supported|have no hashes in common/i;
    const onData = (d) => { for (const s of d.toString().split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) { if (RUIDO.test(s)) continue; lastErr = s; this.log('[rclone]', s); } };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = false;
    proc.on('error', (err) => { exited = true; lastErr = err.message; });
    proc.on('exit', (code) => { exited = true; this.log('rclone exited with code', code); if (this.proc === proc) { this.proc = null; this.mode = null; this.letter = null; if (this.onUnexpectedExit) this.onUnexpectedExit(code); } });
    for (let i = 0; i < 60; i++) {
      if (exited) throw new Error(rcloneMountError(lastErr));
      const mounted = isWindows ? await driveExists(letter) : await fs.promises.stat(target).then((s) => s.dev !== device, () => false);
      if (mounted) { this.mode = 'rclone'; this.letter = letter; this.cifrado = !!cifrado; return { mode: 'rclone', letter }; }
      await sleep(500);
    }
    await this.unmount();
    throw new Error('Timed out waiting for the drive to appear. ' + lastErr);
  }

  _run(cmd, args, ms = 30000) { return runCmd(cmd, args, ms); }

  async _mountNetUse({ letter, port }) {
    await this._run('sc', ['start', 'WebClient']);
    const r = await this._run('net', ['use', `${letter}:`, `http://127.0.0.1:${port}/`, '/persistent:no']);
    if (!r.ok) throw new Error('Native mode failed (net use): ' + r.out.trim() + '\nInstall WinFsp (winfsp.dev) for full mode.');
    this.mode = 'netuse'; this.letter = letter;
    return { mode: 'netuse', letter };
  }

  /**
   * Stops the mount. Bounded: every external command has a timeout and the rclone process tree
   * is force-killed, so quitting can never hang here. rclone keeps unfinished uploads ("dirty"
   * files) in its on-disk VFS cache and resumes them on the next mount, so a hard kill does not
   * lose data; the cache folder is never touched here.
   */
  async unmount() {
    const letter = this.letter;
    const mode = this.mode;
    const p = this.proc;
    this.proc = null;
    this.mode = null; this.letter = null; this.cifrado = null;
    if (mode === 'netuse' && letter) await this._run('net', ['use', `${letter}:`, '/delete', '/y'], 15000);
    if (p) {
      const exited = p.exitCode !== null || p.signalCode !== null;
      if (!exited) {
        const waitExit = new Promise((resolve) => p.once('exit', resolve));
        if (isWindows) {
          // TerminateProcess on rclone itself first (instant), then the whole tree.
          try { p.kill(); } catch {}
          await killTree(p.pid);
        } else {
          await killTree(p.pid, { graceMs: 5000 });
        }
        await Promise.race([waitExit, sleep(5000)]);
      }
      // A killed rclone can leave the FUSE mount attached (ENOTCONN); detach it if still there.
      // (also after a mount that timed out, when mode was never set)
      if (!isWindows) {
        const target = mountPath(letter);
        const still = await Promise.all([fs.promises.stat(target), fs.promises.stat(path.dirname(target))])
          .then(([a, b]) => a.dev !== b.dev, (e) => e.code === 'ENOTCONN' || e.code === 'EIO');
        if (still) await forceUnmount(target);
      }
      if (this.pidFile) await fs.promises.rm(this.pidFile, { force: true }).catch(() => {});
    }
  }

  /** Synchronous, for process 'exit'/crash handlers: make sure rclone does not outlive us. */
  killSync() {
    const p = this.proc;
    if (!p || !p.pid || p.exitCode !== null || p.signalCode !== null) return;
    try { p.kill(); } catch {}
    killTreeSync(p.pid);
    if (this.pidFile) { try { fs.rmSync(this.pidFile, { force: true }); } catch {} }
  }
}

module.exports = { Mounter, limparConfigsRclone, winfspInstalled, freeLetters, driveExists, limparCacheAntigo, mountPath, cacheRemoteName, normalizeVolumeLabel, killTree, killTreeSync, killStaleRclone, runCmd, descendants, fuseUnmountCommands, forceUnmount, fuseProblem, rcloneMountError };
