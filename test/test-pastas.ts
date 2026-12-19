// Pastas = canais privados, com um Telegram falso e o servidor da unidade de verdade (HTTP/WebDAV).
import { assert, executar, sleep } from './helpers.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { IndexStore } from '../src/index-store.js';
import { DriveServer } from '../src/webdav.js';
import { Pastas } from '../src/pastas.js';
import { mesclarIndices } from '../src/sync.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpastas-'));
const agora = () => Math.floor(Date.now() / 1000);

type Ref = { type: 'channel'; id: string; hash: string };
type Message = { id: number; date: number; message: string; info: { name: string; size: number; mime: string }; data: Buffer };
type Box = { msgs: Map<number, Message>; n: number };
type Channel = Box & { id: string; hash: string; title: string };
class FakeTG {
  canais = new Map<string, Channel>(); prox = 100; main: Box = { msgs: new Map(), n: 1 }; apagadas: string[] = []; chamadasCriar = 0;
  canal(id: string): Channel { const channel = this.canais.get(id); assert.ok(channel, `Missing test channel ${id}`); return channel; }
  _box(ref?: Ref | null): Box { return ref ? this.canal(String(ref.id)) : this.main; }
  novoCanal(t: string): Ref { const id = String(this.prox++); this.canais.set(id, { id, hash: 'h' + id, title: t, msgs: new Map(), n: 1 }); return { type: 'channel', id, hash: 'h' + id }; }
  postar(ref: Ref | null, nome: string, dados: Buffer, legenda?: string, date?: number) { const b = this._box(ref); const id = b.n++; b.msgs.set(id, { id, date: date || agora(), message: legenda || '', info: { name: nome, size: dados.length, mime: '' }, data: dados }); return id; }
  async criarCanal(t: string) { this.chamadasCriar++; await sleep(20); return this.novoCanal(t); }
  async renomearCanal(ref: Ref, t: string) { this.canal(ref.id).title = t; }
  async uploadFile(local: string, name: string, caption: string, _onP: unknown, ref: Ref | null) { const d = fs.readFileSync(local); return { msgId: this.postar(ref, name, d, caption), size: d.length }; }
  novoEnvio({ nome, ref }: { nome: string; ref: Ref | null }) { const ch: Buffer[] = []; return { escrever: async (b: Buffer) => { ch.push(Buffer.from(b)); }, concluir: async (caption: string) => { const d = Buffer.concat(ch); return { msgId: this.postar(ref, nome, d, caption), size: d.length }; }, cancelar() {} }; }
  async deleteMessages(ids: number[], ref: Ref | null) { const b = this._box(ref); ids.forEach((i) => { b.msgs.delete(i); this.apagadas.push((ref ? ref.id : 'tdc') + ':' + i); }); }
  async encaminhar(de: Ref | null, ids: number[], para: Ref | null) { const s = this._box(de), d = this._box(para); return ids.map((i) => { const m = s.msgs.get(i); if (!m) return null; const id = d.n++; d.msgs.set(id, { ...m, id }); return id; }); }
  async mensagensExistem(ref: Ref | null, ids: number[]) { const b = this._box(ref); return ids.map((i) => b.msgs.has(i)); }
  async canalExiste(ref: Ref) { return this.canais.has(String(ref.id)); }
  async meusCanais() { return [...this.canais.values()].map((c) => ({ id: c.id, hash: c.hash, title: c.title })); }
  async *varrerCanal(ref: Ref, minId: number) { const b = this._box(ref); for (const m of [...b.msgs.values()].reverse()) if (m.id > minId) yield { msg: m, info: m.info }; }
  async *readRange(pt: { chat?: Ref; msgId: number }, s: number, e: number) { const m = this._box(pt.chat || null).msgs.get(pt.msgId); if (!m) throw Object.assign(new Error('sumiu'), { code: 'ENOENT' }); yield m.data.subarray(s, e + 1); }
}

function req(port: number, method: string, p: string, body?: Buffer | null, headers: Record<string, string> = {}) {
  return new Promise<{ status: number | undefined; body: Buffer }>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p.split('/').map(encodeURIComponent).join('/'), headers: { Authorization: 'Bearer t', ...headers } }, (res) => {
      const ch: Buffer[] = []; res.on('data', (c: Buffer) => ch.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(ch) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

executar('folders', async () => {
  const tg = new FakeTG();
  const index = new IndexStore(path.join(tmp, 'i.json'));
  let srv: InstanceType<typeof DriveServer>;
  const engine = { index, tg, log: () => {}, apagarOrfas: (p: unknown[]) => srv._deleteOrphans(p) };
  const pa = new Pastas(engine as unknown as ConstructorParameters<typeof Pastas>[0]);
  pa._agendar = () => {}; // no teste chamamos processarPendentes na mão
  srv = new DriveServer({ index, storage: tg, tmpDir: path.join(tmp, 't'), token: 't', log: () => {},
    ganchos: { canalPara: (p: string) => pa.canalPara(p), aoCriarPasta: (p: string) => pa.aoCriarPasta(p), aoMover: (a: string, b: string, c: boolean) => pa.aoMover(a, b, c), antesDeApagar: (p: string) => pa.antesDeApagar(p) } });
  const port = Number(await srv.listen(0));
  const url = (p: string) => p;

  // 1) pasta nova na unidade -> canal privado; arquivos vão para o canal da pasta
  assert.strictEqual((await req(port, 'MKCOL', url('/Fotos'))).status, 201);
  const [r1, r2] = await Promise.all([req(port, 'PUT', '/Fotos/a.jpg', Buffer.from('AAAA')), req(port, 'PUT', '/Fotos/b.jpg', Buffer.from('BB'))]);
  assert.strictEqual(r1.status, 201); assert.strictEqual(r2.status, 201);
  await pa.processarPendentes();
  assert.strictEqual(tg.chamadasCriar, 1, 'um canal só por pasta, mesmo com envios ao mesmo tempo');
  const canalFotos = [...tg.canais.values()][0];
  assert.strictEqual(canalFotos.title, 'Fotos');
  assert.strictEqual(canalFotos.msgs.size, 2, 'arquivos guardados no canal da pasta');
  assert.strictEqual(index.get('/Fotos/a.jpg').parts[0].chat.id, canalFotos.id);
  await req(port, 'MKCOL', '/Fotos/2024');
  await req(port, 'PUT', '/Fotos/2024/c.txt', Buffer.from('CCC'));
  assert.strictEqual(canalFotos.msgs.size, 3, 'subpasta usa o canal da pasta de cima');
  await req(port, 'PUT', '/solto.txt', Buffer.from('raiz'));
  assert.strictEqual(tg.main.msgs.size, 1, 'arquivo na raiz vai para o canal principal');
  assert.strictEqual((await req(port, 'GET', '/Fotos/a.jpg')).body.toString(), 'AAAA');
  console.log('OK: pasta nova vira canal e guarda os arquivos');

  // 2) mover arquivo para a pasta -> encaminha para o canal dela e apaga do principal
  await req(port, 'MOVE', '/solto.txt', null, { Destination: '/Fotos/solto.txt' });
  await pa.processarPendentes();
  assert.strictEqual(tg.main.msgs.size, 0);
  assert.strictEqual(canalFotos.msgs.size, 4);
  assert.strictEqual((await req(port, 'GET', '/Fotos/solto.txt')).body.toString(), 'raiz');
  console.log('OK: arquivo movido para a pasta vai para o canal dela');

  // 3) renomear pasta -> renomeia canal
  await req(port, 'MOVE', '/Fotos', null, { Destination: '/Imagens' });
  assert.strictEqual(canalFotos.title, 'Imagens');
  assert.ok(pa.entrada('/Imagens'));
  console.log('OK: renomear a pasta renomeia o canal');

  // 4) apagar arquivo dentro da pasta apaga a mensagem do canal
  await req(port, 'DELETE', '/Imagens/b.jpg');
  assert.strictEqual(canalFotos.msgs.size, 3);
  console.log('OK: apagar arquivo apaga no canal');

  // 5) canal criado pelo celular vira pasta; envios do celular aparecem
  const cel = tg.novoCanal('Meus backup de fotos');
  tg.postar(cel, 'praia.jpg', Buffer.from('PRAIA'));
  const pdfId = tg.postar(cel, 'nota.pdf', Buffer.from('PDF'));
  await pa.detectar(); await pa.importar();
  assert.ok(index.get('/Meus backup de fotos/praia.jpg'), 'canal novo virou pasta');
  assert.strictEqual((await req(port, 'GET', '/Meus backup de fotos/praia.jpg')).body.toString(), 'PRAIA');
  tg.postar(cel, 'depois.mp4', Buffer.from('V'));
  await pa.detectar(); await pa.importar();
  assert.ok(index.get('/Meus backup de fotos/depois.mp4'), 'envio novo pelo celular aparece');
  await pa.importar();
  assert.strictEqual(index.list('/Meus backup de fotos').length, 3, 'sem duplicar');
  // os arquivos enviados pela unidade não são importados de novo
  assert.deepStrictEqual(index.list('/Imagens').map((n) => n.path).sort(), ['/Imagens/2024', '/Imagens/a.jpg', '/Imagens/solto.txt']);
  console.log('OK: canal criado no celular vira pasta sincronizada');

  // 6) apagado no celular -> some da pasta; renomeado no celular -> pasta renomeada
  tg.canal(cel.id).msgs.delete(pdfId);
  await pa.verificarApagados();
  assert.ok(!index.get('/Meus backup de fotos/nota.pdf'));
  tg.canal(cel.id).title = 'Backup Celular';
  await pa.detectar();
  assert.ok(index.get('/Backup Celular/praia.jpg'), 'pasta acompanhou o nome do canal');
  console.log('OK: apagar e renomear pelo celular reflete na unidade');

  // 7) apagar a pasta inteira: canal e mensagens ficam; não volta sozinha; dá para trazer de volta
  const antes = canalFotos.msgs.size;
  await req(port, 'DELETE', '/Imagens');
  assert.strictEqual(canalFotos.msgs.size, antes, 'apagar a pasta não apaga o canal');
  await pa.detectar(); await pa.importar();
  assert.ok(!index.get('/Imagens'), 'pasta tirada não volta sozinha');
  for (const m of canalFotos.msgs.values()) m.date -= 3600; // mensagens antigas (recuperáveis)
  const imagens = pa.lista().find((x) => x.path === '/Imagens'); assert.ok(imagens); pa.reativar(imagens.chave);
  await pa.importar();
  assert.ok(index.get('/Imagens/2024/c.txt'), 'volta no mesmo caminho (subpasta)');
  assert.ok(index.get('/Imagens/a.jpg') && index.get('/Imagens/solto.txt'));
  console.log('OK: apagar a pasta preserva o canal e dá para trazer de volta');

  // 8) canal apagado no Telegram -> pasta sai da unidade e da lista
  tg.canais.delete(cel.id);
  await pa.detectar();
  assert.ok(!index.get('/Backup Celular'));
  assert.ok(!pa.lista().some((x) => x.path === '/Backup Celular'), 'entrada sai da lista de pastas');
  console.log('OK: canal apagado no Telegram some da unidade e da lista');

  // 8b) pasta já tirada da unidade (off) e depois o canal apagado -> também sai da lista
  const extra = tg.novoCanal('Extra');
  tg.postar(extra, 'a.txt', Buffer.from('A'));
  await pa.detectar(); await pa.importar();
  assert.ok(index.get('/Extra/a.txt'), 'canal novo virou pasta com arquivo');
  await req(port, 'DELETE', '/Extra');
  assert.ok(pa.lista().some((x) => x.path === '/Extra' && x.off), 'pasta aparece como fora da unidade');
  tg.canais.delete(String(extra.id));
  await pa.detectar();
  assert.ok(!pa.lista().some((x) => x.path === '/Extra'), 'canal apagado tira a pasta da lista mesmo com ela fora da unidade');
  console.log('OK: pasta fora da unidade cujo canal foi apagado sai da lista');

  // 8c) "Remove from list": tira a entrada sem tocar no canal
  const alvo = tg.novoCanal('Descartavel');
  tg.postar(alvo, 'x.txt', Buffer.from('X'));
  await pa.detectar(); await pa.importar();
  const alvoEntry = pa.lista().find((x) => x.path === '/Descartavel'); assert.ok(alvoEntry); const chaveAlvo = alvoEntry.chave;
  const msgsAntes = tg.canal(String(alvo.id)).msgs.size;
  await req(port, 'DELETE', '/Descartavel');
  pa.esquecer(chaveAlvo);
  assert.ok(!pa.lista().some((x) => x.path === '/Descartavel'), 'entrada sai da lista');
  assert.strictEqual(tg.canal(String(alvo.id)).msgs.size, msgsAntes, 'mensagens do canal intactas');
  console.log('OK: remover da lista não toca no canal');

  // 9) outro computador: as pastas vão junto na mesclagem
  const base = { rev: 1, nodes: [], meta: {} };
  const local = index.toJSON();
  const r = mesclarIndices(base, { rev: 1, nodes: [], meta: {} }, local);
  assert.ok(Object.values(r.json.meta.pastas as Record<string, { title: string }>).some((e) => e.title === 'Imagens'));
  console.log('OK: pastas-canal vão para os outros computadores');

  // 10) reading a root file whose Telegram message was deleted removes it from index + records tombstone
  await req(port, 'PUT', '/hilang-tg.txt', Buffer.from('GONE'));
  const goneNode = index.get('/hilang-tg.txt');
  assert.ok(goneNode, 'uploaded root file exists');
  tg.main.msgs.delete(goneNode.parts[0].msgId);
  await req(port, 'GET', '/hilang-tg.txt').catch(() => {});
  assert.ok(!index.get('/hilang-tg.txt'), 'ENOENT during GET removes ghost entry from index');
  assert.ok(index.meta.tombstones?.['/hilang-tg.txt'] > 0, 'ENOENT during GET records tombstone');
  console.log('OK: GET ENOENT cleans up ghost entry');

  // 11) importar() respects tombstones for older messages
  const tombCh = tg.novoCanal('TombCh');
  const oldMsgId = tg.postar(tombCh, 'old.txt', Buffer.from('OLD'), '', agora() - 60);
  await pa.detectar(); await pa.importar();
  assert.ok(index.get('/TombCh/old.txt'), 'initial import works');
  await req(port, 'DELETE', '/TombCh/old.txt');
  // simulate re-post or lastId reset with an older message than the tombstone
  tg.canal(String(tombCh.id)).msgs.set(oldMsgId, { id: oldMsgId, date: agora() - 60, message: '', info: { name: 'old.txt', size: 3, mime: '' }, data: Buffer.from('OLD') });
  pa.entrada('/TombCh').lastId = 0;
  await pa.importar();
  assert.ok(!index.get('/TombCh/old.txt'), 'importar skips file blocked by newer tombstone');
  console.log('OK: importar respects tombstones');

  // Folder counts include nested files, match case-insensitively, and exclude disabled folders.
  {
    const countIndex = new IndexStore(path.join(tmp, 'counts.json'));
    countIndex.meta.pastas = { '/a': { path: '/A', title: 'A' }, '/a/nested': { path: '/A/Nested', title: 'Nested' }, '/ab': { path: '/AB', title: 'AB', off: true } };
    countIndex.mkdirp('/A/Nested', true); countIndex.mkdirp('/AB', true);
    countIndex.putFile('/A/one.txt', { size: 1, parts: [], mtime: Date.now() });
    countIndex.putFile('/a/Nested/two.txt', { size: 1, parts: [], mtime: Date.now() });
    countIndex.putFile('/AB/three.txt', { size: 1, parts: [], mtime: Date.now() });
    const counts = new Pastas({ index: countIndex } as unknown as ConstructorParameters<typeof Pastas>[0]).lista();
    assert.deepStrictEqual(Object.fromEntries(counts.map((e) => [e.chave, e.arquivos])), { '/a': 2, '/a/nested': 1, '/ab': 0 });
    countIndex.saveNow();
    console.log('OK: folder counts include nested files and exclude disabled folders');
  }

  await srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
