// Looks for a newer GitHub release and decides whether to tell the user about it.
// No Electron here on purpose: the network call is injectable and the rest is pure, so it can be
// tested offline in test/test-atualizacao.ts.

import https from 'node:https';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, copyFile, cp, link, lstat, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const REPO = 'sarthakkaushik927/Tele2Drive';
export const INTERVALO_MS = 60 * 60 * 1000;        // check at most once an hour
const TIMEOUT_MS = 8000;
export const URL_PREFIXO = `https://github.com/${REPO}/releases/tag/`;
export const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
type UpdateCache = { checadoEm?: number; tag?: string; url?: string };

// "v0.11.0" -> [0, 11, 0]; anything unparseable -> null
export function parseVersao(v: unknown): [number, number, number] | null {
  const m = String(v == null ? '' : v).trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// -1 when a < b, 0 when equal (or either side unparseable), 1 when a > b
export function comparar(a: unknown, b: unknown): -1 | 0 | 1 {
  const pa = parseVersao(a);
  const pb = parseVersao(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  // CI releases have a monotonically increasing run number and attempt. A manually
  // built copy without this suffix is older than a published CI build of that version.
  const build = (v: unknown): [number, number] => {
    const m = String(v).match(/-ci\.(\d+)\.(\d+)$/);
    return m ? [Number(m[1]), Number(m[2])] : [0, 0];
  };
  const ca = build(a), cb = build(b);
  for (let i = 0; i < 2; i++) {
    if (ca[i] !== cb[i]) return ca[i] < cb[i] ? -1 : 1;
  }
  return 0;
}

// The cache is only good while it is younger than the interval.
export function precisaChecar(cache?: UpdateCache | null, agora = Date.now(), intervalo = INTERVALO_MS): boolean {
  const t = Number(cache && cache.checadoEm);
  if (!Number.isFinite(t) || t <= 0) return true;
  return agora - t >= intervalo;
}

// What to show the user: null, or { versao, url } for a release newer than the running one.
// A version the user chose to skip stays hidden until something even newer shows up.
export function avaliar({ atual, cache, ignorada }: { atual: string; cache?: UpdateCache | null; ignorada?: string | null }): { versao: string; url: string } | null {
  if (!cache || !cache.tag) return null;
  if (comparar(cache.tag, atual) <= 0) return null;
  if (ignorada && comparar(ignorada, cache.tag) >= 0) return null;
  return {
    versao: String(cache.tag).replace(/^v/i, ''),
    url: cache.url || URL_PREFIXO + cache.tag,
  };
}

// GET a JSON document. Follows one redirect (api.github.com does not need it today, but a
// self-hosted mirror might), fails on any non-200 and on timeouts.
export function httpJson(url: string, { timeout = TIMEOUT_MS }: { timeout?: number } = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const pedido = (alvo: string, saltos: number): void => {
      const req = https.get(alvo, {
        headers: {
          'User-Agent': 'Tele2Drive-update-check',
          Accept: 'application/vnd.github+json',
        },
        timeout,
      }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location?.startsWith('https://api.github.com/') && saltos > 0) {
          res.resume();
          return pedido(res.headers.location, saltos - 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let corpo = '';
        res.setEncoding('utf8');
        res.on('error', reject);
        res.on('data', (c) => { corpo += c; if (corpo.length > 512 * 1024) req.destroy(new Error('response too large')); });
        res.on('end', () => {
          try { resolve(JSON.parse(corpo)); } catch { reject(new Error('invalid JSON')); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
    };
    pedido(url, 1);
  });
}

// Newest published, non-prerelease release. Returns { tag, url } or throws.
export async function buscarRelease({ fetchJson }: { fetchJson?: (url: string) => Promise<unknown> } = {}) {
  const pegar = fetchJson || httpJson;
  const j = await pegar(API_URL);
  if (!j || typeof j !== 'object') throw new Error('empty response');
  const release = j as Record<string, unknown>;
  if (release.draft || release.prerelease) throw new Error('latest release is a draft or prerelease');
  if (!parseVersao(release.tag_name)) throw new Error(`unexpected tag: ${release.tag_name}`);
  const tag = String(release.tag_name);
  return { tag, url: typeof release.html_url === 'string' && release.html_url ? release.html_url : URL_PREFIXO + tag, ...(Array.isArray(release.assets) ? { assets: release.assets } : {}) };
}

type ReleaseAsset = { name: string; url: string; size: number; sha256: string };
const BUILD = /^\d+\.\d+\.\d+-ci\.\d+\.\d+$/;

export function pacoteDaPlataforma(release: { tag: string; assets?: unknown }, platform: string, arch: string): ReleaseAsset {
  const name = platform === 'darwin' && ['arm64', 'x64'].includes(arch) ? 'Tele2Drive-Public-macOS.dmg'
    : platform === 'win32' && arch === 'x64' ? 'Tele2Drive-Public-Setup.exe'
    : platform === 'linux' && arch === 'x64' ? 'Tele2Drive-Public-Linux.AppImage' : '';
  if (!name) throw new Error('In-app updates are unsupported on this platform or architecture.');
  const url = `https://github.com/${REPO}/releases/download/${release.tag}/${name}`;
  const asset = Array.isArray(release.assets) && release.assets.find((a) => a?.name === name);
  if (!/^v\d+\.\d+\.\d+(?:-ci\.\d+\.\d+)?$/.test(release.tag)
    || !asset || asset.browser_download_url !== url || !Number.isSafeInteger(asset.size)
    || asset.size <= 0 || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    throw new Error('GitHub has no matching package with valid verification metadata. Try again later.');
  }
  return { name, url, size: asset.size, sha256: asset.digest.slice(7).toLowerCase() };
}

function abrirDownload(url: string, redirects = 4): Promise<Readable> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.port
      || !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname)) {
      reject(new Error('Unexpected GitHub download redirect.'));
      return;
    }
    const req = https.get(target, {
      timeout: 30_000,
      signal: AbortSignal.timeout(30 * 60_000),
      headers: { 'User-Agent': 'Tele2Drive-updater' },
    }, (res) => {
      if (res.statusCode === 200) { resolve(res); return; }
      res.resume();
      if (res.statusCode && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects) {
        try { resolve(abrirDownload(new URL(res.headers.location, target).href, redirects - 1)); }
        catch (error) { reject(error); }
        return;
      }
      reject(new Error(`Package download failed (HTTP ${res.statusCode}).`));
    });
    req.on('timeout', () => req.destroy(new Error('Package download timed out.')));
    req.on('error', reject);
  });
}

async function verificarFluxo(source: Readable, dest: Writable, asset: ReleaseAsset, progress = (_percent: number) => {}) {
  let size = 0;
  let last = -1;
  const hash = createHash('sha256');
  await pipeline(source, new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > asset.size) { callback(new Error('Download exceeds GitHub’s published size.')); return; }
      hash.update(chunk);
      const percent = Math.floor(size * 100 / asset.size);
      if (percent !== last) { progress(percent); last = percent; }
      callback(null, chunk);
    },
  }), dest);
  if (size !== asset.size) throw new Error('Download size does not match GitHub’s published size.');
  if (hash.digest('hex') !== asset.sha256) throw new Error('Download SHA-256 does not match GitHub’s published digest.');
}

export async function verificarPacote(file: string, asset: ReleaseAsset) {
  await verificarFluxo(createReadStream(file), new Writable({ write(_chunk, _encoding, done) { done(); } }), asset);
}

export async function baixarPacote(asset: ReleaseAsset, file: string, progress: (percent: number) => void, open = abrirDownload) {
  const partial = file + '.part';
  try {
    const source = await open(asset.url);
    await verificarFluxo(source, createWriteStream(partial, { flags: 'wx', mode: 0o600 }), asset, progress);
    await rename(partial, file);
  } finally {
    await rm(partial, { force: true });
  }
}

export async function substituirAppImage(file: string, installed: string, backup: string, asset: ReleaseAsset, replace = rename) {
  const original = await lstat(installed);
  if (!original.isFile() || await realpath(installed) !== installed) throw new Error('Unsupported AppImage layout. Choose a regular AppImage file in a writable directory.');
  const stage = await mkdtemp(path.join(path.dirname(installed), '.tele2drive-update-'));
  try {
    const staged = path.join(stage, 'replacement.AppImage');
    await copyFile(file, staged);
    await verificarPacote(staged, asset);
    await chmod(staged, (original.mode & 0o777) | 0o100);
    await link(installed, backup);
    try {
      await replace(staged, installed);
    } catch (error) {
      await rm(backup);
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * fs.cp that copies *.asar files as plain files. Inside Electron, fs treats every .asar as a folder,
 * so a recursive copy of the install folder fails on resources\app.asar with "Invalid package".
 * Electron's original-fs is the unpatched fs; plain Node has no asar handling and keeps node's cp.
 */
export function cpSemAsar(): typeof cp {
  try {
    return (createRequire(__filename)('original-fs') as typeof import('node:fs')).promises.cp;
  } catch {
    return cp;
  }
}

export async function guardarInstalacaoWindows(installed: string, recovery: string, copy = cpSemAsar()) {
  const temp = await mkdtemp(path.join(path.dirname(recovery), '.previous-'));
  const staged = path.join(temp, 'app');
  try {
    await copy(installed, staged, { recursive: true, errorOnExist: true, force: false });
    await rename(staged, recovery);
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

type Remover = (target: string) => Promise<void>;
const PACOTE = /^\d+\.\d+\.\d+(?:-ci\.\d+\.\d+)?$/;

// original-fs for the same reason as cpSemAsar: recovery copies hold resources\app.asar. The
// retries cover Setup, which can still be open when it starts the new app.
function rmSemAsar(): Remover {
  let remove = rm;
  try { remove = (createRequire(__filename)('original-fs') as typeof import('node:fs')).promises.rm; } catch { /* plain Node */ }
  return (target) => remove(target, { force: true, recursive: true, maxRetries: 10, retryDelay: 500 });
}

const listar = (dir: string) => readdir(dir, { withFileTypes: true }).catch((error) => {
  if (error.code === 'ENOENT') return [];
  throw error;
});

/**
 * Deletes what earlier updates left behind: packages and recovery copies in root/<build>, and the
 * "<AppImage>.previous-<build>" files on Linux. A recovery copy goes only when the running build is
 * its target or newer. Of the newer builds, the pending one and the newest download are kept.
 * Links and unknown names are left alone. Returns what was removed and what could not be.
 */
export async function limparAtualizacoes({ root, atual, pendente, appImages = [], remover = rmSemAsar() }: {
  root: string; atual: string; pendente?: string; appImages?: string[]; remover?: Remover;
}): Promise<{ removidos: string[]; falhas: string[] }> {
  const alvos: string[] = [];
  if (PACOTE.test(atual)) {
    const builds = (await listar(root)).filter((e) => e.isDirectory() && PACOTE.test(e.name)).map((e) => e.name);
    const maisNova = builds.reduce((a, b) => (comparar(b, a) > 0 ? b : a), atual);
    for (const build of builds) {
      const dir = path.join(root, build);
      if (comparar(build, atual) <= 0 || (build !== pendente && build !== maisNova)) alvos.push(dir);
      else {
        // interrupted recovery copies and downloads
        for (const e of await listar(dir)) {
          if ((e.isDirectory() && e.name.startsWith('.previous-')) || (e.isFile() && e.name.endsWith('.part'))) alvos.push(path.join(dir, e.name));
        }
      }
    }
    for (const appImage of new Set(appImages)) {
      const prefixo = path.basename(appImage) + '.previous-';
      for (const e of await listar(path.dirname(appImage))) {
        const build = e.name.slice(prefixo.length);
        if (e.isFile() && e.name.startsWith(prefixo) && PACOTE.test(build) && comparar(build, atual) <= 0) {
          alvos.push(path.join(path.dirname(appImage), e.name));
        }
      }
    }
  }
  const removidos: string[] = [], falhas: string[] = [];
  for (const alvo of alvos) {
    try { await remover(alvo); removidos.push(alvo); } catch (error) { falhas.push(`${alvo}: ${(error as Error).message}`); }
  }
  return { removidos, falhas };
}

/**
 * macOS: the app was renamed from "Tele2Drive Public" to "TeleDrive Public", so Finder keeps both.
 * Returns the old bundle beside the running one, only when its Info.plist has our bundle ID.
 */
export async function appAntigoMac(execPath: string): Promise<string | undefined> {
  const atual = path.resolve(path.dirname(execPath), '..', '..');
  const antigo = path.join(path.dirname(atual), 'Tele2Drive Public.app');
  if (!atual.endsWith('.app') || antigo === atual) return undefined;
  try {
    if (!(await lstat(antigo)).isDirectory() || await realpath(antigo) === await realpath(atual)) return undefined;
    const plist = await readFile(path.join(antigo, 'Contents', 'Info.plist'), 'utf8');
    return /<key>CFBundleIdentifier<\/key>\s*<string>com\.dimzfrantic\.tele2drive\.public<\/string>/.test(plist) ? antigo : undefined;
  } catch {
    return undefined;
  }
}

export async function mostrarNotas(build: string, marker: string, notes: string, existing: boolean, show: (notes: string) => Promise<void>) {
  if (!BUILD.test(build)) return;
  const previous = await readFile(marker, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  if (BUILD.test(previous) && comparar(build, previous) <= 0) return;
  const text = (await readFile(notes, 'utf8')).trim();
  if (!text) throw new Error('Bundled release notes are empty.');
  if (previous || existing) await show(text);
  await writeFile(marker + '.tmp', build, { mode: 0o600 });
  await rename(marker + '.tmp', marker);
}
