// Disk space used by TeleDrive on this computer: measuring it and clearing it. A file in the upload
// cache is only ever deleted when rclone's own record says that Telegram has it (Dirty: false).
import nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// original-fs: the caches can hold .asar files, which Electron's fs would open as archives.
const fsp = (() => {
  try { return (createRequire(__filename)('original-fs') as typeof nodeFs).promises; } catch { return nodeFs.promises; }
})();

export interface Uso { bytes: number; arquivos: number }
export interface UsoUpload extends Uso { pendentes: number; pendentesBytes: number }
interface Arquivo { file: string; bytes: number; mtime: number }

/** Runs `fn` over the items, 16 at a time: one by one is slow with thousands of small files. */
async function cada<T>(itens: readonly T[], fn: (item: T) => Promise<void>) {
  const it = itens.values();
  await Promise.all(Array.from({ length: 16 }, async () => { for (const x of it) await fn(x); }));
}

async function listar(dir: string): Promise<Arquivo[]> {
  const entradas = await fsp.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  const saida: Arquivo[] = [];
  await cada(entradas.filter((e) => e.isFile()), async (e) => {
    const file = path.join(e.parentPath, e.name);
    const st = await fsp.stat(file).catch(() => null);
    if (st) saida.push({ file, bytes: st.size, mtime: st.mtimeMs });
  });
  return saida;
}

const somar = (l: readonly Arquivo[]): Uso => ({ bytes: l.reduce((a, x) => a + x.bytes, 0), arquivos: l.length });

export async function medirPasta(dir: string): Promise<Uso> { return somar(await listar(dir)); }

/** Empties a folder, optionally keeping files changed in the last `recentesMs`. Returns what went. */
export async function esvaziarPasta(dir: string, recentesMs = 0): Promise<Uso> {
  const limite = recentesMs ? Date.now() - recentesMs : Infinity;
  const apagados: Arquivo[] = [];
  await cada((await listar(dir)).filter((x) => x.mtime <= limite), async (x) => {
    await fsp.rm(x.file, { force: true }).then(() => apagados.push(x), () => {});
  });
  await podar(dir);
  return somar(apagados);
}

/** Removes empty subfolders (rmdir refuses the others). */
async function podar(dir: string) {
  const pastas = (await fsp.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => path.join(e.parentPath, e.name));
  for (const p of pastas.sort((a, b) => b.length - a.length)) await fsp.rmdir(p).catch(() => {});
}

/** Upload cache split into files Telegram already has and files still waiting (or of unknown state). */
async function separar(cacheDir: string, remoto: string) {
  const dados = path.join(cacheDir, 'vfs', remoto), meta = path.join(cacheDir, 'vfsMeta', remoto);
  const enviados: (Arquivo & { meta: string })[] = [], pendentes: Arquivo[] = [];
  await cada(await listar(dados), async (x) => {
    const m = path.join(meta, path.relative(dados, x.file));
    let limpo = false;
    try { limpo = JSON.parse(await fsp.readFile(m, 'utf8')).Dirty === false; } catch { /* unknown: keep */ }
    if (limpo) enviados.push({ ...x, meta: m }); else pendentes.push(x);
  });
  return { enviados, pendentes };
}

const remotos = async (cacheDir: string) => (await fsp.readdir(path.join(cacheDir, 'vfs'), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);

export async function medirUpload(cacheDirs: Iterable<string>): Promise<UsoUpload> {
  const uso: UsoUpload = { bytes: 0, arquivos: 0, pendentes: 0, pendentesBytes: 0 };
  for (const d of new Set(cacheDirs)) for (const r of await remotos(d)) {
    const { enviados, pendentes } = await separar(d, r);
    const a = somar(enviados), b = somar(pendentes);
    uso.bytes += a.bytes + b.bytes; uso.arquivos += a.arquivos + b.arquivos;
    uso.pendentes += b.arquivos; uso.pendentesBytes += b.bytes;
  }
  return uso;
}

/** True when the folder of `remoto` holds uploaded copies that could be deleted. */
export async function temEnviados(cacheDir: string, remoto: string) { return (await separar(cacheDir, remoto)).enviados.length > 0; }

/** Deletes the uploaded copies. `pular`: the folder rclone is using right now. */
export async function limparUpload(cacheDirs: Iterable<string>, pular?: string | null): Promise<Uso> {
  const apagados: Arquivo[] = [];
  for (const d of new Set(cacheDirs)) for (const r of await remotos(d)) {
    if (r === pular) continue;
    const { enviados } = await separar(d, r);
    // Data first: a record without data is ignored, data without a record would be kept forever.
    await cada(enviados, async (x) => {
      await fsp.rm(x.file, { force: true }).then(() => { apagados.push(x); return fsp.rm(x.meta, { force: true }); }).catch(() => {});
    });
    await podar(path.join(d, 'vfs', r)); await podar(path.join(d, 'vfsMeta', r));
  }
  return somar(apagados);
}
