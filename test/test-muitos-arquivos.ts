// Thousands of small files: index counters, grouped deletions, grouped publishing and the limit on
// large uploads. Telegram is simulated; these tests check behaviour, not speed.
import { assert, executar, sleep } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bigInt from 'big-integer';
import { Api } from 'telegram';
import { IndexStore } from '../src/index-store.js';
import { FilaExclusao } from '../src/exclusoes.js';
import { Album } from '../src/album.js';
import { DriveServer } from '../src/webdav.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-muitos-'));
const canal = { type: 'channel', id: '77', hash: '1' };
const novoIndice = (nome: string) => new IndexStore(path.join(tmp, nome));

/** What the counters must equal: a full recount of the index. */
function conferir(index: InstanceType<typeof IndexStore>) {
  let files = 0, dirs = 0, bytes = 0;
  const usos = new Map<number, number>();
  for (const n of index.nodes.values()) {
    if (n.path === '/') continue;
    if (n.type === 'dir') { dirs++; continue; }
    files++; bytes += n.size;
    for (const p of n.parts) usos.set(p.msgId, (usos.get(p.msgId) ?? 0) + 1);
  }
  assert.deepEqual(index.stats(), { files, dirs, bytes });
  for (let id = 1; id < 40; id++) assert.equal(index.emUso({ msgId: id }), usos.has(id), `message ${id}`);
}

type Resposta = (pedido: unknown) => Promise<unknown>;
const albumCom = (invoke: Resposta) => new Album((() => ({ invoke })) as unknown as ConstructorParameters<typeof Album>[0]);
const item = (nome: string) => ({ arquivo: new Api.InputFile({ id: bigInt(1), parts: 1, name: nome, md5Checksum: '' }), nome, legenda: `📁 /a__b__/${nome}` });
const documento = (id: number) => new Api.MessageMediaDocument({ document: new Api.Document({ id: bigInt(id), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 0, mimeType: 'x/y', size: bigInt(1), dcId: 2, attributes: [] }) });
const publicado = (pares: [number, bigInt.BigInteger][]) => new Api.Updates({ updates: pares.map(([id, randomId]) => new Api.UpdateMessageID({ id, randomId })), users: [], chats: [], date: 0, seq: 0 });

executar('many small files', async () => {
  // 1. Counters follow every kind of change, including copies that share a message.
  {
    const ix = novoIndice('contas.json');
    ix.mkdirp('/a/b');
    for (let i = 1; i <= 20; i++) ix.putFile(`/a/b/f${i}`, { size: i, parts: [{ msgId: i, size: i }], mtime: 1 });
    conferir(ix);
    ix.putFile('/a/b/f1', { size: 9, parts: [{ msgId: 30, size: 9 }], mtime: 1 });
    ix.copy('/a/b', '/copia', false); conferir(ix);
    ix.remove('/a/b/f2'); conferir(ix);
    assert.ok(ix.emUso({ msgId: 2 }), 'the copy still uses the message');
    ix.remove('/copia/f2'); conferir(ix);
    assert.ok(!ix.emUso({ msgId: 2 }));
    ix.mkdirp('/destino'); ix.putFile('/destino/f3', { size: 1, parts: [{ msgId: 31, size: 1 }], mtime: 1 });
    ix.move('/a/b/f3', '/destino/f3', true); ix.move('/a', '/z', false); conferir(ix);
    const f5 = ix.get('/z/b/f5'); assert.ok(f5);
    ix.trocarParte(f5, 0, { msgId: 33, size: 5 }); conferir(ix);
    const volta = novoIndice('volta.json');
    volta.fromJSON(JSON.parse(JSON.stringify(ix.toJSON()))); conferir(volta);
    ix.remove('/z'); ix.remove('/copia'); ix.remove('/destino'); conferir(ix);
    assert.deepEqual(ix.stats(), { files: 0, dirs: 0, bytes: 0 });
    for (const p of Object.keys(ix.meta.tombstones)) ix._clearTomb(p);
    assert.equal(ix.meta.tombstones, undefined, 'an empty tombstone list is dropped');
    console.log('OK index counters match a full recount');

    const vivo = novoIndice('vivo.json');
    const fim = Date.now() + 1300;
    for (let i = 0; Date.now() < fim; i++) { vivo.mkdir('/p' + i); await sleep(50); }
    assert.ok(fs.existsSync(path.join(tmp, 'vivo.json')), 'saved while changes keep coming');
    for (const x of [ix, vivo]) { if (x._saveTimer) clearTimeout(x._saveTimer); await x.saveAsync(); }
    console.log('OK index is saved during constant activity');
  }

  // 2. Deletions: grouped by 100, never a message in use or from an imported chat, resumed after a restart.
  {
    const arquivo = path.join(tmp, 'exclusoes.json');
    const lotes: { n: number; canal: string | null }[] = [], usados = new Set([5]);
    let falhar = true;
    const opcoes = { emUso: (p: { msgId: number }) => usados.has(p.msgId), arquivo, conta: 'c1', esperaMs: 10 };
    const fila = new FilaExclusao({ ...opcoes, apagar: async (ids, c) => {
      if (falhar) { falhar = false; throw Object.assign(new Error('wait'), { seconds: 0.05 }); }
      assert.ok(!ids.includes(5) && !ids.includes(999));
      lotes.push({ n: ids.length, canal: c?.id ?? null });
    } });
    for (let i = 1; i <= 250; i++) fila.adicionar([{ msgId: i }]);
    fila.adicionar([{ msgId: 7, chat: canal, dono: true }, { msgId: 999, chat: canal }]);
    for (let i = 0; i < 100 && fila.tamanho; i++) await sleep(20);
    assert.equal(fila.tamanho, 0, 'retried after the flood wait');
    assert.deepEqual(lotes.filter((l) => !l.canal).map((l) => l.n), [99, 100, 50]);
    assert.deepEqual(lotes.filter((l) => l.canal), [{ n: 1, canal: '77' }]);
    fila.adicionar([{ msgId: 400 }, { msgId: 401 }]);
    fila.encerrar();
    const vistos: number[] = [];
    const outra = new FilaExclusao({ ...opcoes, conta: 'c2', apagar: async (ids) => { vistos.push(...ids); } });
    await outra.esvaziar();
    assert.equal(vistos.length, 0, 'a list from another account is not used');
    const depois = new FilaExclusao({ ...opcoes, apagar: async (ids) => { vistos.push(...ids); } });
    await depois.esvaziar();
    assert.deepEqual(vistos, [400, 401]);
    depois.encerrar();
    assert.ok(!fs.existsSync(arquivo), 'nothing left to remember');
    console.log('OK deletions are grouped, retried and survive a restart');
  }

  // 3. Publishing: groups of up to 10, each file gets its own message id.
  {
    let doc = 0, msg = 0; const grupos: number[] = [];
    const a = albumCom(async (r) => {
      if (r instanceof Api.messages.UploadMedia) { await sleep(5); return documento(++doc); }
      assert.ok(r instanceof Api.messages.SendMultiMedia);
      grupos.push(r.multiMedia.length);
      assert.ok(r.multiMedia.every((m) => m.message.startsWith('📁 /a__b__/') && !m.entities?.length), 'the path is sent as it is');
      await sleep(5);
      // answered in reverse order: ids must be matched by random id, not by position
      return publicado(r.multiMedia.map((m) => [++msg, m.randomId] as [number, bigInt.BigInteger]).reverse());
    });
    const r = await Promise.all(Array.from({ length: 24 }, (_, i) => a.publicar('tdc', new Api.InputPeerSelf(), item(`f${i}`))));
    assert.equal(new Set(r.map((x) => x.id)).size, 24);
    assert.ok(grupos.every((n) => n <= 10) && grupos.length <= 4, 'groups: ' + grupos.join());
    console.log('OK 24 files published in', grupos.length, 'calls');
  }

  // 4. A refused group falls back to single messages; an unclear failure must not send twice.
  {
    let individuais = 0;
    const recusa = albumCom(async (r) => {
      if (r instanceof Api.messages.UploadMedia) return documento(1);
      if (r instanceof Api.messages.SendMultiMedia) throw Object.assign(new Error('x'), { errorMessage: 'MEDIA_INVALID' });
      assert.ok(r instanceof Api.messages.SendMedia);
      assert.ok(r.randomId); return publicado([[++individuais, r.randomId]]);
    });
    const publicar = (a: Album) => Promise.allSettled([1, 2, 3].map((i) => a.publicar('tdc', new Api.InputPeerSelf(), item('g' + i))));
    assert.deepEqual((await publicar(recusa)).map((x) => x.status), ['fulfilled', 'fulfilled', 'fulfilled']);
    assert.equal(individuais, 3);
    let envios = 0;
    const rede = albumCom(async (r) => { if (r instanceof Api.messages.UploadMedia) return documento(1); envios++; throw new Error('connection lost'); });
    assert.deepEqual((await publicar(rede)).map((x) => x.status), ['rejected', 'rejected', 'rejected']);
    assert.equal(envios, 1);
    console.log('OK group refused: sent one by one; connection lost: not sent twice');
  }

  // 5. Large uploads run 3 at a time; small ones pass them, and DELETE does not wait for Telegram.
  {
    const ix = novoIndice('servidor.json');
    ix.mkdirp('/d');
    let abertos = 0, maximo = 0, msg = 0; const soltar: (() => void)[] = [];
    const storage = {
      novoEnvio: ({ tamanho }: { tamanho: number }) => {
        const grande = tamanho > 10 * 1024 * 1024;
        if (grande) maximo = Math.max(maximo, ++abertos);
        return { async escrever() {}, async concluir() { if (grande) { await new Promise<void>((r) => soltar.push(r)); abertos--; } return { msgId: ++msg, size: tamanho }; }, cancelar() {} };
      },
      deleteMessages: () => new Promise(() => {}), // Telegram never answers
    };
    const fila = new FilaExclusao({ apagar: storage.deleteMessages as () => Promise<void>, emUso: (p) => ix.emUso(p), esperaMs: 5 });
    const srv = new DriveServer({ index: ix, storage, token: undefined, tmpDir: undefined, log: () => {}, onActivity: undefined, ganchos: undefined, exclusoes: fila });
    const url = `http://127.0.0.1:${await srv.listen(0)}`;
    const grandes = Array.from({ length: 5 }, (_, i) => fetch(`${url}/d/g${i}.bin`, { method: 'PUT', body: Buffer.alloc(11 * 1024 * 1024) }));
    while (soltar.length < 3) await sleep(10);
    assert.equal((await fetch(`${url}/d/pequeno.txt`, { method: 'PUT', body: 'x' })).status, 201, 'small file finished while large ones hold every slot');
    assert.equal((await fetch(`${url}/d/pequeno.txt`, { method: 'DELETE' })).status, 204);
    assert.equal(fila.tamanho, 1);
    let feitos = 0; void Promise.all(grandes.map((g) => g.then(() => feitos++)));
    while (feitos < 5) { soltar.shift()?.(); await sleep(5); }
    assert.equal(maximo, 3);
    fila.encerrar(); await srv.close();
    if (ix._saveTimer) clearTimeout(ix._saveTimer); await ix.saveAsync();
    console.log('OK large uploads limited, small files and deletions never wait');
  }
  await sleep(50);
  fs.rmSync(tmp, { recursive: true, force: true });
});
