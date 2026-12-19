'use strict';
// Monta o servidor WebDAV local como letra de unidade.
// Modo principal: rclone + WinFsp (rápido, com cache, sem limite de tamanho).
// Modo reserva: cliente WebDAV nativo do Windows (net use) — limite de 50 MB por arquivo.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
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
  const label = String(value ?? '').trim() || 'Tele2Drive';
  if (label.length > 32 || /[\x00-\x1f\x7f\\/:*?"<>|]/.test(label)) {
    throw new Error('Drive label must be at most 32 characters and cannot contain filesystem separators or reserved characters.');
  }
  return label;
}

function winfspInstalled() {
  const candidates = [
    'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll',
    'C:\\Program Files\\WinFsp\\bin\\winfsp-x64.dll',
  ];
  return candidates.some((p) => fs.existsSync(p));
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

class Mounter {
  constructor({ rclonePath, cacheDir, log }) {
    this.rclonePath = rclonePath;
    this.cacheDir = cacheDir;
    this.log = log || (() => {});
    this.proc = null;
    this.mode = null;
    this.letter = null;
    this.cacheRemoteName = null;
  }

  hasRclone() { return fs.existsSync(this.rclonePath); }

  async mount({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId }) {
    letter = String(letter || 'T').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) || 'T';
    if (!isWindows) {
      if (!this.hasRclone()) throw new Error('The bundled rclone binary is missing.');
      const target = mountPath(letter);
      await fs.promises.mkdir(target, { recursive: true });
      const stat = await fs.promises.lstat(target);
      if (!stat.isDirectory() || (await fs.promises.readdir(target)).length) {
        throw new Error(`Mount folder must be an empty directory: ${target}`);
      }
      const parent = await fs.promises.stat(path.dirname(target));
      if (stat.dev !== parent.dev) throw new Error(`Mount folder is already mounted: ${target}`);
      return this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId, device: stat.dev });
    }
    if (await driveExists(letter)) throw new Error(`Drive ${letter}: is already in use. Pick another one.`);
    if (this.hasRclone() && winfspInstalled()) return this._mountRclone({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId });
    if (!winfspInstalled()) this.log('WinFsp not found — using the native Windows mode (50 MB limit per file).');
    return this._mountNetUse({ letter, port });
  }

  async _mountRclone({ letter, port, token, label, cacheSizeGB, comCache, userId, channelId, device }) {
    const target = mountPath(letter);
    label = normalizeVolumeLabel(label);
    this.cacheRemoteName = cacheRemoteName(userId, channelId);
    fs.mkdirSync(this.cacheDir, { recursive: true });
    // rclone buffers uploads in a temp folder. Without --temp-dir it uses the Windows temp
    // folder on C:, which can hold gigabytes during large copies. Keep it next to the cache.
    const tmpRclone = path.join(this.cacheDir, 'tmp');
    fs.mkdirSync(tmpRclone, { recursive: true });
    // Rclone hashes command-line/environment backend overrides into its VFS cache
    // name. A private named config keeps the cache stable across random HTTP ports
    // and tokens, while a different Telegram user or channel gets a different cache.
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-rclone-'));
    const configPath = path.join(configDir, 'rclone.conf');
    const cleanupConfig = () => fs.promises.rm(configDir, { recursive: true, force: true }).catch(() => {});
    try {
      fs.writeFileSync(configPath, `[${this.cacheRemoteName}]\ntype = webdav\nurl = http://127.0.0.1:${port}/\nbearer_token = ${token}\nvendor = other\n`, { mode: 0o600 });
    } catch (err) { await cleanupConfig(); throw err; }
    const args = [
      'mount', `${this.cacheRemoteName}:`, isWindows ? `${letter}:` : target,
      `--temp-dir=${tmpRclone}`,
      // Even immediate uploads need write caching: Explorer may seek or resize
      // files during a copy. With cache mode off rclone rejects those writes.
      `--vfs-cache-mode=${comCache ? 'full' : 'writes'}`,
      `--vfs-cache-max-size=${cacheSizeGB || 10}G`,
      '--vfs-cache-max-age=168h',
      `--vfs-write-back=${comCache ? '3s' : '0s'}`,
      '--vfs-read-chunk-size=16M',
      '--vfs-read-chunk-size-limit=256M',
      '--buffer-size=1M', // ícones/miniaturas leem pouco: não puxar 16 MB adiantados de cada arquivo
      '--dir-cache-time=10s',
      '--poll-interval=0',
      '--timeout=2h',
      '--contimeout=30s',
      '--low-level-retries=20',
      '--transfers=2',
      `--cache-dir=${this.cacheDir}`,
      ...(isWindows || process.platform === 'darwin' ? [`--volname=${label}`] : []),
      ...(isWindows ? ['-o', 'FileSystemName=Tele2Drive'] : []),
      '--log-level=NOTICE',
      '--no-checksum',
      `--config=${configPath}`,
    ];
    this.log('Mounting with rclone at', target, comCache ? '(full disk cache)' : '(write cache, immediate upload)');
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
    let lastErr = '';
    const RUIDO = /is recommended for this remote|symlinks not supported|have no hashes in common/i;
    const onData = (d) => { for (const s of d.toString().split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) { if (RUIDO.test(s)) continue; lastErr = s; this.log('[rclone]', s); } };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = false;
    proc.on('error', (err) => { exited = true; lastErr = err.message; });
    proc.on('exit', (code) => { exited = true; this.log('rclone exited with code', code); if (this.proc === proc) { this.proc = null; this.mode = null; this.letter = null; if (this.onUnexpectedExit) this.onUnexpectedExit(code); } });
    for (let i = 0; i < 60; i++) {
      if (exited) throw new Error('rclone could not mount: ' + lastErr);
      const mounted = isWindows ? await driveExists(letter) : await fs.promises.stat(target).then((s) => s.dev !== device, () => false);
      if (mounted) { this.mode = 'rclone'; this.letter = letter; return { mode: 'rclone', letter }; }
      await sleep(500);
    }
    this.unmount();
    throw new Error('Timed out waiting for the drive to appear. ' + lastErr);
  }

  _run(cmd, args) {
    return new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout) + String(stderr) })));
  }

  async _mountNetUse({ letter, port }) {
    await this._run('sc', ['start', 'WebClient']);
    const r = await this._run('net', ['use', `${letter}:`, `http://127.0.0.1:${port}/`, '/persistent:no']);
    if (!r.ok) throw new Error('Native mode failed (net use): ' + r.out.trim() + '\nInstall WinFsp (winfsp.dev) for full mode.');
    this.mode = 'netuse'; this.letter = letter;
    return { mode: 'netuse', letter };
  }

  async unmount() {
    const letter = this.letter;
    if (this.mode === 'netuse' && letter) await this._run('net', ['use', `${letter}:`, '/delete', '/y']);
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill(); } catch {}
      // garante que o processo saiu (o WinFsp desmonta junto)
      if (isWindows) await this._run('taskkill', ['/PID', String(p.pid), '/T', '/F']);
      else if (p.exitCode === null && p.signalCode === null) await Promise.race([new Promise((resolve) => p.once('exit', resolve)), sleep(5000)]);
    }
    this.mode = null; this.letter = null;
  }
}

module.exports = { Mounter, winfspInstalled, freeLetters, driveExists, limparCacheAntigo, mountPath, cacheRemoteName, normalizeVolumeLabel };
