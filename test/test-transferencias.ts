// Pause, resume and cancel through the real local server, over real HTTP connections. Telegram is
// simulated. When rclone is available (vendor/), its VFS cache is exercised too, without a mount:
// "rclone serve webdav" uses the same write-back queue as "rclone mount".
import { assert, executar, sleep } from './helpers.js';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DriveServer } from '../src/webdav.js';
import { Engine } from '../src/engine.js';
import { IndexStore } from '../src/index-store.js';
import { ControleTransferencias, type Transferencia, type VistaTransferencia } from '../src/transferencias.js';

const MiB = 1024 * 1024;
const GRANDE = 24 * MiB; // more than the socket buffers hold

async function ate(ok: () => unknown, oque: string, ms = 8000) {
  const fim = Date.now() + ms;
  while (!ok()) { if (Date.now() > fim) throw new Error('Timed out: ' + oque); await sleep(10); }
}

class Armazem {
  id = 0; recebido = 0; atraso = 0;
  apagadas: number[] = []; pausas: boolean[] = [];
  novoEnvio({ onProgress }: { onProgress?: (n: number) => void }) {
    const msgId = ++this.id;
    let size = 0, cancelado = false;
    return {
      escrever: async (b: Buffer) => {
        if (this.atraso) await sleep(this.atraso);
        if (cancelado) throw new Error('Upload cancelled');
        size += b.length; this.recebido += b.length; onProgress?.(size);
      },
      concluir: async () => ({ msgId, size }),
      cancelar: () => { cancelado = true; },
      pausar: (v: boolean) => { this.pausas.push(v); },
    };
  }
  async deleteMessages(ids: number[]) { this.apagadas.push(...ids); }
  async *readRange(_p: unknown, s: number, e: number) {
    for (let o = s; o <= e; o += MiB) { await sleep(1); yield Buffer.alloc(Math.min(MiB, e - o + 1), 1); }
  }
}

function pedir(port: number, method: string, p: string, body?: Buffer) {
  const r: { status: number; bytes: number; fim: boolean; req: http.ClientRequest } = { status: 0, bytes: 0, fim: false, req: null as unknown as http.ClientRequest };
  r.req = http.request({ port, host: '127.0.0.1', method, path: p, agent: false, headers: body ? { 'content-length': body.length } : {} }, (res) => {
    r.status = res.statusCode ?? 0;
    res.on('data', (b: Buffer) => { r.bytes += b.length; });
    res.on('close', () => { r.fim = true; });
    res.on('error', () => {});
  });
  r.req.on('error', () => { r.fim = true; });
  r.req.end(body);
  return r;
}

async function portaLivre(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

executar('transfers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-transf-'));
  const index = new IndexStore(path.join(dir, 'i.json'));
  const st = new Armazem();
  const controle = new ControleTransferencias();
  const server = new DriveServer({ index, storage: st, controle, tmpDir: undefined, token: undefined, log: () => {}, onActivity: undefined, ganchos: undefined, exclusoes: undefined });
  server.carenciaApagar = 0;
  const port = Number(await server.listen(0));
  const ativas = (): Transferencia[] => [...server.active.values()];
  const achar = (p: string) => ativas().find((t) => t.path === p);
  const dados = Buffer.alloc(GRANDE, 7);
  let rclone: ReturnType<typeof spawn> | null = null;
  try {
    // 1. Pause stops the data, resume finishes the same request with every byte.
    st.atraso = 5;
    const a = pedir(port, 'PUT', '/a.bin', dados);
    await ate(() => (achar('/a.bin')?.done ?? 0) > MiB, 'first bytes');
    const ta = achar('/a.bin') as Transferencia;
    controle.pausar(ta);
    await ate(() => server._grandes === 0, 'paused upload gives its slot back');
    const parado = st.recebido;
    await sleep(150);
    assert.equal(st.recebido, parado, 'nothing is sent while paused');
    assert.ok(parado < GRANDE);
    assert.equal(controle.ver(ta).estado, 'pausada');
    structuredClone(controle.ver(ta)); // must cross the IPC boundary
    controle.continuar(ta);
    await ate(() => a.fim, 'resumed upload ends');
    assert.equal(a.status, 201);
    assert.equal(index.get('/a.bin').size, GRANDE);
    assert.deepEqual(st.pausas, [true, false]);
    assert.equal(controle.resumo().recentes[0].estado, 'feito');
    console.log('OK: pause and resume an upload');

    // 2. Paused large files do not block others, and a paused request sent again stays paused.
    st.atraso = 1;
    const presos = ['/p1', '/p2', '/p3'].map((p) => pedir(port, 'PUT', p, dados));
    await ate(() => ativas().length === 3 && ativas().every((t) => t.done > 0), 'three uploads');
    for (const t of ativas()) controle.pausar(t);
    const outro = pedir(port, 'PUT', '/other', dados);
    await ate(() => outro.fim, 'a fourth large file goes through');
    assert.equal(outro.status, 201);
    const antigo = achar('/p1');
    const denovo = pedir(port, 'PUT', '/p1', dados);
    await ate(() => achar('/p1') && achar('/p1') !== antigo && !ativas().includes(antigo as Transferencia), 'new request replaces the paused one');
    assert.equal(controle.ver(achar('/p1') as Transferencia).estado, 'pausada');
    // 3. A resumed upload whose client left never publishes the file.
    presos[1].req.destroy();
    controle.continuarTudo();
    await ate(() => !ativas().length && denovo.fim, 'the rest ends');
    assert.equal(denovo.status, 201);
    assert.equal(index.get('/p2'), null);
    assert.ok(index.get('/p3'));
    assert.equal(server._grandes, 0, 'every slot returned');
    // the same with a file small enough to sit in the socket buffers, and with a deleted file
    controle.pausarTudo([]);
    const pequeno = pedir(port, 'PUT', '/small', Buffer.alloc(300 * 1024));
    pedir(port, 'PUT', '/gone', Buffer.alloc(300 * 1024));
    await ate(() => ativas().length === 2, 'new uploads wait during "pause all"');
    await sleep(50);
    pequeno.req.destroy();
    index.putFile('/gone', { size: 0, parts: [], mtime: Date.now() });
    await ate(() => pedir(port, 'DELETE', '/gone') && !achar('/gone'), 'deleting drops the paused upload');
    controle.continuarTudo();
    await ate(() => !ativas().length, 'abandoned uploads end');
    assert.equal(index.get('/small'), null, 'an abandoned upload is not published');
    assert.equal(index.get('/gone'), null, 'a deleted file does not come back');
    console.log('OK: slots, repeated requests and abandoned paused uploads');

    // 4. "Pause all" with one file resumed on its own; cancelling keeps the previous version.
    controle.pausarTudo([]);
    const um = pedir(port, 'PUT', '/one', dados);
    const dois = pedir(port, 'PUT', '/a.bin', dados);
    await ate(() => ativas().length === 2, 'both wait');
    controle.continuar(achar('/one') as Transferencia);
    await ate(() => um.fim, 'resumed one ends');
    assert.equal(um.status, 201);
    const versao = index.get('/a.bin');
    controle.cancelar(achar('/a.bin') as Transferencia);
    await ate(() => !ativas().length, 'cancelled');
    assert.equal(index.get('/a.bin'), versao);
    assert.equal(controle.resumo().recentes[0].estado, 'cancelada');
    dois.req.destroy();
    const protegido = server.protegerVersao('/a.bin');
    const d1 = pedir(port, 'DELETE', '/a.bin');
    await ate(() => d1.fim, 'protected delete');
    assert.equal(index.get('/a.bin'), versao, 'the version on Telegram survives the cancel');
    protegido();
    const d2 = pedir(port, 'DELETE', '/a.bin');
    await ate(() => d2.fim, 'normal delete');
    assert.equal(index.get('/a.bin'), null);
    controle.continuarTudo();
    console.log('OK: pause all, resume one, cancel');

    // 5. Downloads: pause, resume, cancel; a cancelled one is refused for a while.
    const g = pedir(port, 'GET', '/one');
    await ate(() => (achar('/one')?.done ?? 0) > MiB, 'download runs');
    const tg = achar('/one') as Transferencia;
    controle.pausar(tg);
    await sleep(100);
    const lido = tg.done;
    await sleep(100);
    assert.equal(tg.done, lido);
    assert.ok(lido < GRANDE);
    controle.continuar(tg);
    await ate(() => g.fim, 'download ends');
    assert.equal(g.bytes, GRANDE);
    const g2 = pedir(port, 'GET', '/one');
    await ate(() => achar('/one'), 'second download');
    controle.pausar(achar('/one') as Transferencia);
    controle.cancelar(achar('/one') as Transferencia);
    await ate(() => g2.fim && !ativas().length, 'cancelled download ends');
    const g3 = pedir(port, 'GET', '/one');
    await ate(() => g3.fim, 'refused');
    assert.equal(g3.status, 403);
    console.log('OK: downloads');

    // 6. The engine cancels an upload by deleting it from the drive first; a failure changes nothing.
    const engine = new Engine({ dataDir: path.join(dir, 'engine'), rclonePath: '', config: {}, saveConfig: () => {}, log: undefined, onState: undefined });
    engine.controle = controle; engine.server = server;
    const raiz = path.join(dir, 'drive');
    fs.mkdirSync(path.join(raiz, 'x.bin'), { recursive: true }); // a folder: unlink fails
    engine.mounter.mode = 'rclone'; engine.mounter.letter = 'T';
    engine._raizMontada = () => raiz;
    controle.pausarTudo([]);
    pedir(port, 'PUT', '/x.bin', dados);
    await ate(() => achar('/x.bin'), 'upload to cancel');
    const id = (achar('/x.bin') as Transferencia).id;
    await assert.rejects(engine.cancelarTransferencia(id), /Could not cancel/);
    assert.equal((engine.state().activity as VistaTransferencia[])[0].estado, 'pausada');
    fs.rmdirSync(path.join(raiz, 'x.bin'));
    fs.writeFileSync(path.join(raiz, 'x.bin'), 'x');
    await engine.cancelarTransferencia(id);
    await ate(() => !ativas().length, 'cancelled through the engine');
    assert.equal(fs.existsSync(path.join(raiz, 'x.bin')), false);
    assert.throws(() => engine.pausarTransferencia(id), /already ended/);
    controle.continuarTudo();
    engine.server = null; engine.mounter.mode = null; engine.mounter.letter = null;
    engine._encerrado = true;
    console.log('OK: cancel through the engine');

    // 7. Real rclone: deleting the file from the drive ends a paused upload for good.
    const exe = path.join(__dirname, '..', 'vendor', process.platform === 'win32' ? 'rclone.exe' : 'rclone');
    if (!fs.existsSync(exe)) { console.log('SKIPPED: rclone checks (vendor/rclone not downloaded)'); return; }
    const p2 = await portaLivre();
    const conf = path.join(dir, 'rclone.conf');
    fs.writeFileSync(conf, `[fake]\ntype = webdav\nurl = http://127.0.0.1:${port}/\nvendor = other\n`);
    rclone = spawn(exe, ['serve', 'webdav', 'fake:', `--addr=127.0.0.1:${p2}`, `--config=${conf}`, `--cache-dir=${path.join(dir, 'cache')}`,
      '--vfs-cache-mode=writes', '--vfs-write-back=1s', '--dir-cache-time=1s', '--low-level-retries=20'], { stdio: 'ignore', windowsHide: true });
    let pronto = false;
    await ate(() => { if (!pronto) { const t = pedir(p2, 'PROPFIND', '/'); t.req.on('response', () => { pronto = true; }); } return pronto; }, 'rclone starts', 20000);
    controle.pausarTudo([]);
    const velho = index.get('/other'), numero = st.id;
    const w = [pedir(p2, 'PUT', '/novo.bin', dados), pedir(p2, 'PUT', '/other', dados)];
    await ate(() => w.every((x) => x.fim), 'files staged in the rclone cache', 20000);
    await ate(() => achar('/novo.bin') && achar('/other'), 'rclone starts sending', 20000);
    const solta = server.protegerVersao('/other');
    for (const p of ['/novo.bin', '/other']) {
      const del = pedir(p2, 'DELETE', p);
      await ate(() => del.fim, 'rclone deletes ' + p, 15000);
      assert.equal(del.status, 204);
      const t = achar(p);
      if (t) controle.cancelar(t);
    }
    solta();
    controle.continuarTudo();
    await sleep(5000);
    assert.equal(ativas().length, 0, 'rclone does not send cancelled files again');
    assert.equal(st.id, numero, 'no new upload was opened');
    assert.equal(index.get('/novo.bin'), null);
    assert.equal(index.get('/other'), velho, 'the replaced version is still there');
    console.log('OK: real rclone forgets cancelled uploads and keeps the replaced version');
  } finally {
    if (rclone) { const saiu = new Promise((r) => rclone?.once('exit', r)); rclone.kill(); await saiu; }
    await server.close();
    if (index._saveTimer) clearTimeout(index._saveTimer);
    await index._saveChain;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
