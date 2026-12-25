// Saved connections (test, then choose), download routes and the "clear cache" functions. Offline.
import { assert, executar, sleep } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bigInt from 'big-integer';
import { Api } from 'telegram';
import { Conexoes, DIRETA } from '../src/conexoes.js';
import { enderecosDoDc, Rotas } from '../src/rotas.js';
import { Baixador } from '../src/baixador.js';
import { medirUpload, limparUpload, esvaziarPasta } from '../src/cache-local.js';
import { Engine } from '../src/engine.js';

const HEX = '0123456789abcdef0123456789abcdef';
const MTP = `tg://proxy?server=mt.example.org&port=443&secret=${HEX}`;
const SOCKS = 'https://t.me/socks?server=127.0.0.1&port=1080&user=alice&pass=s3cret-pw';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-conexoes-'));
const MiB = 1024 * 1024;

const dcs = [
  { id: 2, ipAddress: '10.0.0.1', port: 443 },
  { id: 2, ipAddress: '10.0.0.9', port: 443, mediaOnly: true },
  { id: 2, ipAddress: '10.0.0.1', port: 443, static: true },
  { id: 2, ipAddress: '::1', port: 443, ipv6: true },
  { id: 2, ipAddress: '10.0.0.8', port: 443, cdn: true },
  { id: 4, ipAddress: '10.0.4.1', port: 443 },
];

function gravar(file: string, dados: string) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, dados); }
/** One file in rclone's cache, with its record. `sujo` undefined: no record at all. */
function noCache(cache: string, remoto: string, nome: string, tam: number, sujo?: boolean) {
  gravar(path.join(cache, 'vfs', remoto, nome), 'x'.repeat(tam));
  if (sujo !== undefined) gravar(path.join(cache, 'vfsMeta', remoto, nome), JSON.stringify({ Dirty: sujo, Size: tam }));
}

executar('connections and caches', async () => {
  // 1. The list: links, duplicates, refused lines, no secrets in what the window receives.
  {
    const c = new Conexoes('');
    const r = c.adicionar(`${MTP}\n${SOCKS}\n${MTP}\ntg://proxy?server=x&port=1&secret=zz-secret socks5://bob:pw2@10.1.1.1:9050`);
    assert.equal(r.adicionadas, 3);
    assert.equal(r.ignoradas.length, 2);
    assert.ok(!JSON.stringify(r.ignoradas).includes('zz-secret'));
    assert.throws(() => c.adicionar({ type: 'socks5', host: '10.1.1.1', port: 9050, username: 'bob', password: 'pw2' }), /already in the list/);
    const visivel = JSON.stringify(c.lista(DIRETA));
    for (const s of [HEX, 's3cret-pw', 'pw2']) assert.ok(!visivel.includes(s));
    const l = c.lista(DIRETA);
    assert.deepEqual([l[0].id, l[0].ativa, l.length], [DIRETA, true, 4]);
    const igual = new Conexoes(c.serializar());
    assert.deepEqual(igual.lista(l[1].id).map((x) => [x.id, x.ativa]), l.map((x, i) => [x.id, i === 1]));
    assert.equal(new Conexoes('{broken').lista(DIRETA).length, 1);

    let juntos = 0, maximo = 0;
    await c.testar(async (p) => {
      maximo = Math.max(maximo, ++juntos); await sleep(10); juntos--;
      if (p?.type === 'mtproto') throw new Error('The server refused the connection.');
      return p ? 42.4 : 120;
    });
    assert.deepEqual(c.lista(DIRETA).map((x) => [x.teste?.estado, x.teste?.ms]), [['ok', 120], ['falhou', undefined], ['ok', 42], ['ok', 42]]);
    assert.ok(maximo > 1, 'tests run side by side');
    console.log('OK connection list and tests');
  }

  // 2. Engine: nothing is chosen on a first run, choosing saves it, secrets stay in encrypted keys.
  {
    let gravado: Record<string, unknown> = {};
    const novo = (config: object) => new Engine({ dataDir: path.join(tmp, 'eng'), rclonePath: 'x', config, saveConfig: (c) => { gravado = JSON.parse(JSON.stringify(c)); } });
    const e = novo({});
    assert.equal(e.state().conexaoEscolhida, false);
    const { lista } = e.adicionarConexoes(SOCKS);
    const id = lista[1].id;
    assert.equal(e.state().conexaoEscolhida, false, 'adding is not choosing');
    assert.deepEqual(await e.usarConexao(id), { proxy: 'SOCKS5 proxy 127.0.0.1:1080 (with login)', reconectado: false });
    assert.equal(e.conexoes().ativa, id);
    assert.throws(() => e.removerConexao(id), /in use/);
    assert.throws(() => e.removerConexao(DIRETA), /cannot be removed/);
    const { proxySecret, conexoesSalvas, ...resto } = gravado;
    assert.equal(proxySecret, 's3cret-pw');
    assert.ok(String(conexoesSalvas).includes('s3cret-pw'));
    assert.ok(!JSON.stringify(resto).includes('s3cret-pw') && !JSON.stringify(e.state()).includes('s3cret-pw'));
    const chaves = /SECRET_KEYS = \[([^\]]+)\]/.exec(fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8'));
    assert.ok(chaves?.[1].includes("'proxySecret'") && chaves[1].includes("'conexoesSalvas'"), 'main.js encrypts both');
    assert.equal(novo(gravado).conexoes().ativa, id, 'kept after a restart');
    await e.usarConexao(DIRETA);
    assert.deepEqual([e.conexoes().ativa, e.conexoes().escolhida, e.conexoes().lista.length], [DIRETA, true, 2]);
    e.removerConexao(id);
    assert.equal(e.conexoes().lista.length, 1);
    const antigo = novo({ proxy: { type: 'mtproto', host: 'mt.example.org', port: 443 }, proxySecret: HEX });
    assert.deepEqual([antigo.conexoes().lista.length, antigo.conexoes().escolhida], [2, true], 'proxy from an older version joins the list');
    console.log('OK choose a connection');
  }

  // 3. Routes: addresses are filtered, all timed first, then the fastest; slower ones timed again later.
  {
    const ends = enderecosDoDc(dcs, 2);
    assert.deepEqual(ends.map((x) => [x.ip, x.media]), [['10.0.0.9', true], ['10.0.0.1', false]]);
    let agora = 1e6; const trocas: string[] = [];
    const r = new Rotas(ends, (x) => trocas.push(x.ip), () => agora);
    const baixar = (ms: Record<string, number>, n = 1) => { let ip = ''; for (let i = 0; i < n; i++) { const x = r.escolher(); assert.ok(x); ip = x.ip; r.registrar(x.chave, MiB, ms[ip]); } return ip; };
    assert.equal(baixar({ '10.0.0.9': 50, '10.0.0.1': 200 }, 5), '10.0.0.9');
    agora += 3 * 60 * 1000;
    r.registrar('10.0.0.9:443', MiB, 50);
    assert.equal(baixar({ '10.0.0.9': 50, '10.0.0.1': 200 }), '10.0.0.1', 'slower address timed again');
    baixar({ '10.0.0.9': 2000, '10.0.0.1': 60 }, 12);
    agora += 3 * 60 * 1000;
    r.registrar('10.0.0.9:443', MiB, 2000);
    assert.equal(baixar({ '10.0.0.9': 2000, '10.0.0.1': 60 }, 12), '10.0.0.1', 'switched after a slowdown');
    assert.deepEqual(trocas, ['10.0.0.9', '10.0.0.1']);
    r.falhou('10.0.0.1:443'); assert.equal(r.escolher()?.ip, '10.0.0.9');
    r.falhou('10.0.0.9:443'); assert.equal(r.escolher(), null);
    agora += 61 * 1000; assert.ok(r.escolher(), 'tried again after the pause');
    console.log('OK fastest route');
  }

  // 4. Download pool: one request per connection, dead addresses skipped, fallback when none works.
  {
    let maximo = 0, abertas = 0, quebradas = new Set(['10.0.0.9']);
    class Sender {
      ip = ''; voando = 0; ligado = false; _retries = 0; _isMainSender = true; _onConnectionBreak = () => {};
      reconnect() {}
      async connect(c: { o: { ip: string } }) { this.ip = c.o.ip; if (quebradas.has(this.ip)) return false; abertas++; return this.ligado = true; }
      isConnected() { return this.ligado; }
      async disconnect() { if (this.ligado) abertas--; this.ligado = false; }
      async send(p: Api.upload.GetFile) {
        maximo = Math.max(maximo, ++this.voando);
        await sleep(5); this.voando--;
        if (p.offset.equals(666)) throw Object.assign(new Error('x'), { errorMessage: 'FILE_REFERENCE_EXPIRED' });
        return { bytes: Buffer.alloc(MiB) };
      }
    }
    const cliente = { session: { dcId: 2 }, _connection: class { constructor(readonly o: object) {} }, _createExportedSender: () => new Sender(), invoke: async () => ({ dcOptions: dcs }) };
    class Cliente { getSender() {} }
    const b = new Baixador(() => Object.assign(new Cliente(), cliente));
    const pedir = (offset: number) => b.baixar(2, new Api.upload.GetFile({ location: new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), thumbSize: '' }), offset: bigInt(offset), limit: MiB }), 1000);
    const lidos = await Promise.all(Array.from({ length: 24 }, () => pedir(0)));
    assert.ok(lidos.every((x) => x?.length === MiB), 'the dead address did not fail any read');
    assert.equal(maximo, 1);
    await assert.rejects(pedir(666), { errorMessage: 'FILE_REFERENCE_EXPIRED' }, 'errors about the file reach the caller');
    b.fechar(); await sleep(20);
    assert.equal(abertas, 0, 'every connection closed');
    quebradas = new Set(['10.0.0.9', '10.0.0.1']);
    assert.equal(await pedir(0), null, 'falls back to the normal connection');
    const mt = new Baixador(() => Object.assign(new Cliente(), cliente, { _proxy: { MTProxy: true } }));
    assert.equal(await mt.baixar(2, {} as Api.upload.GetFile, 1000), null, 'an MTProto proxy keeps its own route');
    b.fechar(); mt.fechar();
    console.log('OK download connections');
  }

  // 5. Clearing: uploaded copies go, anything Telegram may not have stays.
  {
    const cache = path.join(tmp, 'cache');
    noCache(cache, 'r1', 'a/enviado.bin', 100, false);
    noCache(cache, 'r1', 'a/esperando.bin', 30, true);
    noCache(cache, 'r1', 'b/sem-registro.bin', 7);
    noCache(cache, 'r2', 'enviado.bin', 50, false);
    assert.deepEqual(await medirUpload([cache, cache]), { bytes: 187, arquivos: 4, pendentes: 2, pendentesBytes: 37 });
    assert.deepEqual(await limparUpload([cache], 'r1'), { bytes: 50, arquivos: 1 });
    assert.deepEqual(await limparUpload([cache]), { bytes: 100, arquivos: 1 });
    assert.deepEqual(await medirUpload([cache]), { bytes: 37, arquivos: 2, pendentes: 2, pendentesBytes: 37 });
    assert.ok(fs.existsSync(path.join(cache, 'vfsMeta/r1/a/esperando.bin')), 'record of a waiting file kept');
    gravar(path.join(tmp, 't/novo'), 'n'); gravar(path.join(tmp, 't/velho'), 'vv'); fs.utimesSync(path.join(tmp, 't/velho'), 1, 1);
    assert.deepEqual(await esvaziarPasta(path.join(tmp, 't'), 60000), { bytes: 2, arquivos: 1 });
    assert.ok(fs.existsSync(path.join(tmp, 't/novo')));

    // Through the engine, with the drive mounted: unmount, clear, mount again on the same letter.
    const e = new Engine({ dataDir: path.join(tmp, 'eng2'), rclonePath: 'x', config: { pastaCache: tmp }, saveConfig: () => {} });
    noCache(cache, 'r1', 'c/enviado.bin', 10, false);
    const passos: string[] = [];
    Object.assign(e.mounter, { mode: 'rclone', letter: 'T', cacheRemoteName: 'r1' });
    Object.assign(e, {
      unmount: async () => { passos.push('unmount'); Object.assign(e.mounter, { mode: null, letter: null }); },
      mount: async (l: string) => { passos.push('mount ' + l); },
      server: { active: new Map([['x', { type: 'baixando', done: 0 }]]) },
    });
    await assert.rejects(e.limparCaches({ upload: true }), /being transferred/);
    Object.assign(e, { server: { active: new Map() } });
    const r = await e.limparCaches({ upload: true });
    assert.deepEqual([r.liberados, r.pendentes, passos], [10, 2, ['unmount', 'mount T']]);
    clearTimeout(e._emitT ?? undefined);
    console.log('OK caches cleared, waiting files kept');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});
