// Ícones/miniaturas: leitura "preguiçosa" e região de ícones do .exe (o pré-carregador PowerShell foi removido, #13).
import { assert, executar, sleep } from './helpers.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { TelegramStorage, regiaoIconesPE } from '../src/telegram.js';

const MB = 1024 * 1024;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdicones-'));
const EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'regedit.exe');

executar('preview and icons', async () => {
  // ---------- leitura: abrir o começo de um arquivo não baixa 16 MB ----------
  const tg = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '' });
  let pedidos: number[] = [], simult = 0, maxSimult = 0;
  tg._getChunk = async (part, o) => { pedidos.push(o); simult++; maxSimult = Math.max(maxSimult, simult); await sleep(30); simult--; return Buffer.alloc(MB, 1); };
  const part = { msgId: 1, size: 64 * MB };
  for await (const b of tg.readRange(part, 0, 16 * MB - 1)) { assert.ok(b.length); break; } // Windows leu o começo e fechou
  await sleep(100);
  assert.ok(pedidos.length <= 2, `miniatura baixou ${pedidos.length} pedaços (esperado <= 2)`);
  pedidos = []; maxSimult = 0;
  let total = 0;
  for await (const b of tg.readRange(part, 0, 16 * MB - 1)) total += b.length;
  assert.strictEqual(total, 16 * MB);
  assert.strictEqual(maxSimult, 4, 'leitura contínua (cópia) acelera para 4 em paralelo');
  console.log('OK: ler o começo baixa 1-2 pedaços; cópia continua em 4 paralelos');

  if (process.platform !== 'win32' || !fs.existsSync(EXE)) {
    assert.strictEqual(regiaoIconesPE(Buffer.from('not an executable')), null);
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('OK: streaming checks; Windows PE and shell fixtures unavailable');
    return;
  }

  // ---------- região dos ícones de um .exe de verdade ----------
  const exe = fs.readFileSync(EXE);
  const r = regiaoIconesPE(exe.subarray(0, MB));
  assert.ok(r && r.inicio > 0 && r.inicio + r.tam <= exe.length, 'achou a seção de recursos do .exe');
  assert.strictEqual(regiaoIconesPE(Buffer.from('não é exe')), null);
  console.log(`OK: ícones do regedit.exe ficam em ${r.inicio}..${r.inicio + r.tam} (${exe.length} bytes)`);

  // .exe grande (ícones no fim): ao abrir a pasta, busca o começo E o pedaço dos ícones; depois vem do disco
  const ELECTRON = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(ELECTRON) && process.argv.includes('--offline')) {
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('OK: Windows PE checks; Electron executable fixture unavailable');
    return;
  }
  const fd = fs.openSync(ELECTRON, 'r');
  const tamGrande = fs.fstatSync(fd).size;
  const lerArq = (o: number, n: number) => { const b = Buffer.alloc(Math.min(n, tamGrande - o)); fs.readSync(fd, b, 0, b.length, o); return b; };
  const grande = { subarray: (s: number, e: number) => lerArq(s, e - s) };
  const pe = regiaoIconesPE(lerArq(0, MB));
  assert.ok(pe && pe.inicio > 100 * MB, 'no electron.exe os ícones ficam lá no fim');
  const dir = path.join(tmp, 'previas');
  const falso = () => {
    const t = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '', cacheDir: dir });
    t._aquecerMensagens = async () => {};
    t._getChunk = async (pt, o) => { baixados.push(o); return lerArq(o, MB); };
    return t;
  };
  let baixados: number[] = [];
  const pexe = { msgId: 7, size: tamGrande, chat: { type: 'self' } };
  const t1 = falso();
  t1.preaquecer([{ path: '/Programas/app.exe', parts: [pexe] }]);
  for (let i = 0; i < 100 && (t1._trabalhando || t1._filaPrev.length); i++) await sleep(20);
  await sleep(100);
  const esperado = [0];
  for (let o = Math.floor(pe.inicio / MB) * MB; o < pe.inicio + pe.tam; o += MB) if (o > 0) esperado.push(o);
  assert.deepStrictEqual([...new Set(baixados)].sort((a, b) => a - b), esperado);
  const t2 = falso(); baixados = [];
  const ler = async (s: number, e: number) => { const out: Buffer[] = []; for await (const b of t2.readRange(pexe, s, e)) out.push(b); return Buffer.concat(out); };
  assert.ok((await ler(0, 4095)).equals(grande.subarray(0, 4096)));
  assert.ok((await ler(pe.inicio, pe.inicio + 999)).equals(grande.subarray(pe.inicio, pe.inicio + 1000)));
  assert.deepStrictEqual(baixados, [], 'cabeçalho e ícones vieram do cache em disco');
  console.log('OK: .exe — começo e pedaço dos ícones pré-carregados e guardados');
  fs.closeSync(fd);

  fs.rmSync(tmp, { recursive: true, force: true });
});
