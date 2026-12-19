// Teste de ponta a ponta SEM Telegram: armazenamento falso em pasta local,
// servidor WebDAV real e montagem real com rclone + WinFsp.
// Uso: corepack pnpm exec tsx test/test-drive.ts
import fs from 'node:fs';
const fsp = fs.promises; // na unidade montada use SEMPRE async: o mesmo processo serve os arquivos
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { assert, executar, sleep } from './helpers.js';
import { IndexStore } from '../src/index-store.js';
import { DriveServer } from '../src/webdav.js';
import { Mounter, freeLetters, cacheRemoteName } from '../src/mount.js';

type Part = { msgId: number; size: number };
type FileEntry = { size: number; parts: Part[] };

class FakeStorage {
  n = 1;
  uploads = 0;
  deleted: number[] = [];
  constructor(readonly dir: string) { fs.mkdirSync(dir, { recursive: true }); }
  async uploadFile(local: string, _name: string, _caption: string, onP?: (progress: number) => void) { const id = this.n++; fs.copyFileSync(local, path.join(this.dir, String(id))); this.uploads++; onP?.(1); return { msgId: id, size: fs.statSync(local).size }; }
  novoEnvio() {
    const id = this.n++, file = path.join(this.dir, String(id));
    const opened = fsp.open(file, 'w');
    let size = 0;
    return {
      escrever: async (b: Buffer) => {
        const handle = await opened;
        let offset = 0;
        while (offset < b.length) offset += (await handle.write(b, offset, b.length - offset)).bytesWritten;
        size += b.length;
      },
      concluir: async () => { await (await opened).close(); this.uploads++; return { msgId: id, size }; },
      cancelar: () => { opened.then((handle) => handle.close()).then(() => fsp.rm(file, { force: true })).catch(() => {}); },
    };
  }
  async deleteMessages(ids: number[]) { for (const id of ids) { fs.rmSync(path.join(this.dir, String(id)), { force: true }); this.deleted.push(id); } }
  async *readRange(pt: Part | number, s: number, e: number) { const id = typeof pt === 'object' ? pt.msgId : pt; const fd = fs.openSync(path.join(this.dir, String(id)), 'r'); try { let pos = s; while (pos <= e) { const len = Math.min(1 << 20, e - pos + 1); const b = Buffer.alloc(len); const r = fs.readSync(fd, b, 0, len, pos); if (!r) break; yield b.subarray(0, r); pos += r; } } finally { fs.closeSync(fd); } }
}

const sha = (b: Buffer) => crypto.createHash('sha1').update(b).digest('hex');

executar('drive integration', async () => {
  const largeTest = process.argv.includes('--large');
  if (largeTest) {
    const space = await fsp.statfs(os.tmpdir());
    assert.ok(space.bavail * space.bsize >= 7 * 1024 ** 3, 'The optional multi-GiB test requires 7 GiB free in the temporary directory');
  }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'teledisco-test-'));
  const index = new IndexStore(path.join(base, 'indice.json'));
  const storage = new FakeStorage(path.join(base, 'fake-telegram'));
  const token = 'tok' + Date.now();
  const server = new DriveServer({ index, storage, tmpDir: path.join(base, 'temp'), token, log: console.log });
  if (process.env.TELE2DRIVE_TEST_TRACE) {
    const handle = server._handle.bind(server);
    server._handle = (req, res) => {
      res.once('finish', () => console.log('WebDAV', req.method, req.url, req.headers.destination || '', res.statusCode));
      return handle(req, res);
    };
  }
  const port = Number(await server.listen(0));
  console.log('servidor na porta', port);

  // 1) testes HTTP diretos
  const H = { Authorization: `Bearer ${token}` };
  let r = await fetch(`http://127.0.0.1:${port}/`, { method: 'PROPFIND', headers: { ...H, Depth: '1' } });
  assert.strictEqual(r.status, 207);
  r = await fetch(`http://127.0.0.1:${port}/`, { method: 'PROPFIND' });
  assert.strictEqual(r.status, 401, 'sem token deve recusar');
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A`, { method: 'MKCOL', headers: H });
  assert.strictEqual(r.status, 201);
  const data = crypto.randomBytes(3 * 1024 * 1024 + 123);
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { method: 'PUT', headers: H, body: data });
  assert.strictEqual(r.status, 201);
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { headers: { ...H, Range: 'bytes=1048570-2097160' } });
  assert.strictEqual(r.status, 206);
  const part = Buffer.from(await r.arrayBuffer());
  assert.ok(part.equals(data.subarray(1048570, 2097161)), 'range incorreto');
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { method: 'MOVE', headers: { ...H, Destination: `http://127.0.0.1:${port}/Pasta%20A/renomeado.bin` } });
  assert.strictEqual(r.status, 201);
  assert.ok(index.get('/Pasta A/renomeado.bin') && !index.get('/Pasta A/arquivo ç.bin'));
  assert.strictEqual(storage.uploads, 1, 'mover não pode reenviar');
  console.log('OK: HTTP (PROPFIND, MKCOL, PUT, Range, MOVE, token)');

  // Hosted CI runners do not have permission to install or mount FUSE/WinFsp.
  // Exercise the real HTTP server and storage behavior without mounting a drive.
  if (process.argv.includes('--http-only')) {
    await server.close();
    if (index._saveTimer) clearTimeout(index._saveTimer);
    await index._saveChain;
    await fsp.rm(base, { recursive: true, force: true });
    console.log('OK: HTTP-only drive integration');
    return;
  }

  // 2) montagem real
  const letter = (await freeLetters(undefined)).reverse()[0];
  assert.ok(letter, 'A free Windows drive letter is required for the integration test');
  const mounter = new Mounter({ rclonePath: path.join(__dirname, '..', 'vendor', 'rclone.exe'), cacheDir: path.join(base, 'cache'), log: (...a: unknown[]) => console.log(...a), pidFile: undefined });
  try {
    const m = await mounter.mount({ letter, port, token, label: 'TeleDiscoTeste', cacheSizeGB: largeTest ? 4 : 1, userId: '1', channelId: '2', comCache: false, cifrado: false });
    console.log('montado', m);
    const root = `${letter}:\\`;
    const ls = await fsp.readdir(root);
    assert.deepStrictEqual(ls, ['Pasta A']);
    const got = await fsp.readFile(path.join(root, 'Pasta A', 'renomeado.bin'));
    assert.strictEqual(sha(got), sha(data), 'leitura pela unidade difere');
    console.log('OK: leitura pela unidade', letter);

    await fsp.mkdir(path.join(root, 'Nova Pasta', 'Sub'), { recursive: true });
    const big = crypto.randomBytes(12 * 1024 * 1024);
    // Explorer can allocate and write out of order. The write cache must accept
    // seeks/resizes, then upload the finished file intact.
    const handle = await fsp.open(path.join(root, 'Nova Pasta', 'Sub', 'grande.dat'), 'w');
    try {
      const middle = big.length / 2;
      await handle.truncate(big.length);
      await handle.write(big.subarray(middle), 0, middle, middle);
      await handle.write(big.subarray(0, middle), 0, middle, 0);
    } finally { await handle.close(); }
    await fsp.writeFile(path.join(root, 'nota.txt'), 'olá TeleDisco');
    await fsp.rename(path.join(root, 'nota.txt'), path.join(root, 'Nova Pasta', 'nota-movida.txt'));
    // espera o write-back do rclone enviar
    for (let i = 0; i < 60; i++) {
      const n = index.get('/Nova Pasta/Sub/grande.dat');
      const t = index.get('/Nova Pasta/nota-movida.txt');
      if (n && n.size === big.length && t && t.size > 0 && !index.get('/nota.txt')) break;
      await sleep(500);
    }
    const n: FileEntry | null = index.get('/Nova Pasta/Sub/grande.dat');
    assert.ok(n && n.size === big.length, 'arquivo grande não chegou ao índice');
    const cacheRemotes = await fsp.readdir(path.join(base, 'cache', 'vfs'));
    assert.ok(cacheRemotes.includes(cacheRemoteName('1', '2')), 'VFS cache uses the stable named remote');
    const chunks: Buffer[] = [];
    for (const p of n.parts) for await (const b of storage.readRange(p, 0, p.size - 1)) chunks.push(b);
    assert.strictEqual(sha(Buffer.concat(chunks)), sha(big), 'conteúdo enviado difere');
    assert.ok(index.get('/Nova Pasta/nota-movida.txt'), 'renomear entre pastas falhou');
    console.log('OK: escrita, pastas e mover pela unidade');

    if (largeTest) {
      const size = 2051 * 1024 * 1024;
      const file = path.join(root, 'Nova Pasta', 'multi-gib.bin');
      const expected = crypto.createHash('sha256');
      const chunk = Buffer.alloc(1024 * 1024);
      const start = Date.now();
      const out = await fsp.open(file, 'w');
      try {
        for (let i = 0; i < size / chunk.length; i++) {
          chunk.writeUInt32LE(i);
          expected.update(chunk);
          let offset = 0;
          while (offset < chunk.length) offset += (await out.write(chunk, offset, chunk.length - offset)).bytesWritten;
        }
      } finally { await out.close(); }
      const deadline = Date.now() + 180000;
      while (Date.now() < deadline && index.get('/Nova Pasta/multi-gib.bin')?.size !== size) await sleep(500);
      const entry: FileEntry | null = index.get('/Nova Pasta/multi-gib.bin');
      assert.ok(entry);
      assert.equal(entry.size, size, 'multi-GiB upload reached the index');
      assert.equal(entry.parts.length, 9, 'large payload split into independent Telegram documents');
      const actual = crypto.createHash('sha256');
      for (const part of entry.parts) for await (const b of storage.readRange(part, 0, part.size - 1)) actual.update(b);
      assert.equal(actual.digest('hex'), expected.digest('hex'), 'all bytes preserved across the mounted filesystem');
      console.log(`OK: 2051 MiB actual drive write, 9 segments and matching SHA-256 (${((Date.now() - start) / 1000).toFixed(1)} seconds, local simulated storage)`);
    }

    await fsp.rm(path.join(root, 'Nova Pasta'), { recursive: true, force: true });
    for (let i = 0; i < 40 && index.get('/Nova Pasta'); i++) await sleep(500);
    assert.ok(!index.get('/Nova Pasta'), 'apagar pasta falhou');
    console.log('OK: apagar pasta; mensagens apagadas:', storage.deleted.length);
    assert.ok(!fs.existsSync(path.join(base, 'temp')), 'WebDAV should stream without its own temporary file');
    console.log('OK: seek-compatible write cache; WebDAV streams directly to storage');
  } finally {
    await mounter.unmount();
    await server.close();
    if (index._saveTimer) clearTimeout(index._saveTimer);
    await index._saveChain;
    await fsp.rm(base, { recursive: true, force: true });
  }
  console.log('\nTODOS OS TESTES PASSARAM');
});
