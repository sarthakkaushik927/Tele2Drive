// Login salvo (reconexão sem internet / sessão encerrada) e cache de carregamento (prévias).
import { assert, executar, sleep } from './helpers.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { Engine } from '../src/engine.js';
import { TelegramStorage } from '../src/telegram.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdlogin-'));

executar('login and preview cache', async () => {
  // ---------- login salvo ----------
  const salvo = { session: 'SESSAO-SALVA', apiId: '1', apiHash: 'a'.repeat(32) };
  let gravado: { session?: string } = {};
  const e = new Engine({ dataDir: path.join(tmp, 'd1'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  assert.strictEqual(e.state().status, 'reconectando', 'abre já reconectando (não mostra QR)');
  let falhas = 2, entrou = false;
  e._newClient = () => { e.tg = { connect: async () => { if (falhas-- > 0) throw new Error('sem internet'); }, sessaoValida: async () => true, disconnect: () => {} } as unknown as NonNullable<typeof e.tg>; };
  e._afterLogin = async function () { entrou = true; this.status = 'conectado'; };
  const qr = e.startQr(); // a tela tenta gerar QR enquanto reconecta: tem que ser ignorado
  assert.strictEqual(await qr, undefined);
  const t0 = Date.now();
  assert.strictEqual(await e.resume(), true);
  assert.ok(entrou && e.status === 'conectado');
  assert.ok(Date.now() - t0 > 10000, 'tentou de novo depois de falhar');
  assert.strictEqual((e.config as { session?: string }).session, 'SESSAO-SALVA', 'login continua salvo');
  console.log('OK: sem internet ao ligar, reconecta sozinho com o login salvo');

  const e2 = new Engine({ dataDir: path.join(tmp, 'd2'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  e2._newClient = () => { e2.tg = { connect: async () => {}, sessaoValida: async () => false, disconnect: () => {} } as unknown as NonNullable<typeof e2.tg>; };
  assert.strictEqual(await e2.resume(), false);
  assert.strictEqual(e2.status, 'desconectado');
  assert.strictEqual(gravado.session, '', 'sessão encerrada no Telegram: pede login de novo');
  console.log('OK: sessão encerrada pelo Telegram pede login de novo');

  const e3 = new Engine({ dataDir: path.join(tmp, 'd3'), rclonePath: 'x', config: { ...salvo }, saveConfig: () => {} });
  e3._newClient = () => { e3.tg = { connect: async () => { throw new Error('sem internet'); }, disconnect: () => {} } as unknown as NonNullable<typeof e3.tg>; };
  const pr = e3.resume();
  await sleep(300);
  e3.pararReconexao();
  assert.strictEqual(await pr, false);
  assert.strictEqual(e3.status, 'desconectado', '"Entrar com outra conta" funciona');
  console.log('OK: dá para trocar de conta enquanto reconecta');

  // ---------- cache de carregamento ----------
  const dir = path.join(tmp, 'previas');
  const mk = () => new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '', cacheDir: dir });
  const MB = 1024 * 1024;
  let baixados: number[] = [];
  const falso = (tg: ReturnType<typeof mk>) => { tg._getChunk = async (part, o) => { baixados.push(o); return Buffer.alloc(Math.min(MB, part.size - o), o / MB + 1); }; tg._aquecerMensagens = async () => {}; return tg; };
  const video = { path: '/v/filme.mp4', parts: [{ msgId: 5, size: 5 * MB + 10, chat: { type: 'channel', id: '9', hash: '1' } }] };
  const ler = async (tg: ReturnType<typeof mk>, pt: (typeof video.parts)[number], s: number, e: number) => { const out: Buffer[] = []; for await (const b of tg.readRange(pt, s, e)) out.push(b); return Buffer.concat(out); };

  const tg1 = falso(mk());
  tg1.preaquecer([video, { path: '/v/a.txt', parts: [{ msgId: 6, size: 100 }] }]);
  for (let i = 0; i < 50 && (tg1._trabalhando || tg1._filaPrev.length); i++) await sleep(20);
  await sleep(100);
  assert.deepStrictEqual(baixados.sort((a, b) => a - b), [0, 5 * MB], 'abrir a pasta baixa começo e fim do vídeo (txt não)');

  const tg2 = falso(mk()); // depois de reiniciar o app
  baixados = [];
  const inicio = await ler(tg2, video.parts[0], 0, 1000);
  assert.strictEqual(inicio.length, 1001);
  assert.strictEqual(inicio[0], 1);
  const fim = await ler(tg2, video.parts[0], 5 * MB, 5 * MB + 9);
  assert.strictEqual(fim.length, 10);
  assert.deepStrictEqual(baixados, [], 'começo e fim vieram do cache em disco, sem baixar');
  await ler(tg2, video.parts[0], 2 * MB, 2 * MB + 5);
  assert.deepStrictEqual(baixados, [2 * MB], 'o meio do arquivo é baixado normalmente');
  assert.ok(tg2.previas);
  assert.ok(tg2.previas.info().arquivos >= 2);
  await tg2.previas.limpar();
  assert.strictEqual(tg2.previas.info().arquivos, 0);
  // Simultaneous Explorer requests for the same region share one download and
  // one cache insertion; a dropped background request cannot leak its queue key.
  baixados = [];
  await Promise.all(Array.from({ length: 12 }, () => ler(tg2, video.parts[0], 0, 1000)));
  assert.deepStrictEqual(baixados, [0]);
  assert.strictEqual(tg2.previas.info().bytes, MB);
  const uploadState = tg2 as unknown as { _activeUploads: number };
  uploadState._activeUploads = 1;
  tg2.preaquecer([{ path: '/v/another.mp4', parts: [{ msgId: 99, size: MB }] }]);
  assert.strictEqual(tg2._filaPrev.length, 0, 'preview work must yield to uploads');
  uploadState._activeUploads = 0;
  const lots = Array.from({ length: 200 }, (_, i) => ({ path: `/v/${i}.mp4`, parts: [{ msgId: i + 100, size: MB }] }));
  for (let i = 0; i < lots.length; i += 16) tg2.preaquecer(lots.slice(i, i + 16));
  assert.ok(tg2._filaPrev.length <= 32 && tg2._naFila.size <= 33, 'prefetch queue must stay bounded');
  await tg2.disconnect();
  for (let i = 0; i < 50 && tg2._trabalhando; i++) await sleep(20);
  assert.strictEqual(tg2._filaPrev.length, 0);
  console.log('OK: cache de carregamento (prévias) em disco');

  fs.rmSync(tmp, { recursive: true, force: true });
});
