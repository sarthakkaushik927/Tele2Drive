// Offline upload pipeline tests. Telegram is SIMULATED at the MTProto sender level:
// these tests measure concurrency, timeouts, cancellation and segment math, not live throughput.
import { assert, executar, sleep } from './helpers.js';
import { Readable } from 'node:stream';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { Api } from 'telegram';
import { TelegramStorage } from '../src/telegram.js';
import { DriveServer, PART_SIZE } from '../src/webdav.js';
import { IndexStore } from '../src/index-store.js';

const KiB = 1024, MiB = 1024 * KiB;
const UP_PARTE = 512 * KiB;
const TG_MAX_PARTS = 4000; // Telegram's per-file part limit for non-premium accounts
type PartRequest = Api.upload.SaveFilePart | Api.upload.SaveBigFilePart;
type FakeOptions = { latency?: number; hang?: (req: PartRequest, sender: {sent: number}) => boolean };

/** Fake GramJS client exposing the internals the upload pool uses (no own getSender). */
function fakeClient({ latency = 3, hang = () => false }: FakeOptions = {}) {
  const stats = { senders: [] as FakeSender[], inFlight: 0, maxInFlight: 0, perFile: new Map<string, number>(), maxPerFile: 0,
    parts: new Map<string, Map<number, { size: number; total: number | null }>>(), sendFiles: [] as Array<{k: string; parts: number; big: boolean}>, events: [] as Array<{t: string; k: string; part?: number}> };
  class FakeSender {
    connected = false; isConnecting = false; isReconnecting = false; disconnected = false; sent = 0;
    constructor() { stats.senders.push(this); }
    async connect() { await sleep(1); this.connected = true; return true; }
    isConnected() { return this.connected; }
    async disconnect() { this.connected = false; this.disconnected = true; }
    send(req: PartRequest) {
      this.sent++;
      const k = req.fileId.toString();
      if (hang(req, this)) return new Promise(() => {}); // dead socket: never answers
      stats.inFlight++; stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      const f = (stats.perFile.get(k) || 0) + 1; stats.perFile.set(k, f); stats.maxPerFile = Math.max(stats.maxPerFile, f);
      stats.events.push({ t: 'part', k, part: req.filePart });
      return sleep(latency).then(() => {
        stats.inFlight--; stats.perFile.set(k, (stats.perFile.get(k) || 0) - 1);
        if (!stats.parts.has(k)) stats.parts.set(k, new Map());
        stats.parts.get(k)?.set(req.filePart, { size: req.bytes.length, total: req instanceof Api.upload.SaveBigFilePart ? req.fileTotalParts : null });
        return true;
      });
    }
  }
  class FakeClient {
    session = { dcId: 2 }; _connection = class { constructor(readonly o: unknown) {} }; _log = null;
    getSender() { throw new Error('the dedicated upload pool should be used'); }
    _createExportedSender() { return new FakeSender(); }
    async getDC() { return { ipAddress: '127.0.0.1', port: 443 }; }
    async sendFile(_peer: unknown, o: {file: Api.InputFile | Api.InputFileBig}) {
      const k = o.file.id.toString();
      stats.events.push({ t: 'sendFile-start', k });
      await sleep(40); // Telegram assembling the segment
      const got = stats.parts.get(k);
      assert.ok(got);
      assert.equal(got.size, o.file.parts, 'every part acknowledged before sendFile');
      stats.sendFiles.push({ k, parts: o.file.parts, big: o.file instanceof Api.InputFileBig });
      stats.events.push({ t: 'sendFile-end', k });
      return { id: stats.sendFiles.length };
    }
    async disconnect() {}
  }
  return { client: new FakeClient(), stats };
}

function storage(opts?: FakeOptions) {
  const tg = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '' });
  const { client, stats } = fakeClient(opts);
  tg.client = client as unknown as typeof tg.client;
  tg.peer = {} as unknown as NonNullable<typeof tg.peer>;
  return { tg, stats };
}

const zeros = Buffer.alloc(MiB);
function body(size: number) {
  const r = Readable.from((function* () { for (let o = 0; o < size; o += 64 * KiB) yield zeros.subarray(0, Math.min(64 * KiB, size - o)); })());
  return Object.assign(r, { headers: { 'content-length': String(size) } });
}

const activeUploads = (tg: object) => (tg as { _activeUploads: number })._activeUploads;
executar('upload pipeline', async () => {
  // 1. Parts are spread over several dedicated connections, bounded per file and globally.
  {
    const { tg, stats } = storage();
    const files = [0, 1, 2].map((n) => tg.novoEnvio({ nome: `f${n}.bin`, tamanho: 20 * MiB, cifrar: undefined, onProgress: undefined, ref: undefined }));
    await Promise.all(files.map(async (e) => { for (let o = 0; o < 20 * MiB; o += 64 * KiB) await e.escrever(zeros.subarray(0, 64 * KiB)); await e.concluir(''); }));
    const used = stats.senders.filter((s) => s.sent > 0).length;
    assert.ok(used >= 2 && used <= tg.upConexoes, `parts spread over ${used} connections`);
    assert.ok(stats.maxPerFile <= 12, 'at most 12 parts of one file in flight: ' + stats.maxPerFile);
    assert.ok(stats.maxInFlight > 6 && stats.maxInFlight <= tg.upGlobal, 'global in-flight bound: ' + stats.maxInFlight);
    assert.equal(tg._upVoando, 0, 'all global slots returned');
    await tg.disconnect();
    assert.ok(stats.senders.every((s) => s.disconnected), 'upload connections closed on disconnect');
    console.log(`OK: ${used} upload connections, ${stats.maxInFlight} parts in flight (<= ${tg.upGlobal}), <= ${stats.maxPerFile} per file, closed on disconnect`);
  }

  // 2. A dead connection (request never answered) times out, is dropped, and the part is retried elsewhere.
  {
    let hung = 0;
    const { tg, stats } = storage({ hang: (req) => req.filePart === 3 && hung++ === 0 });
    tg.upTimeoutMs = 150;
    const e = tg.novoEnvio({ nome: 'stall.bin', tamanho: 8 * MiB, cifrar: undefined, onProgress: undefined, ref: undefined });
    for (let o = 0; o < 8 * MiB; o += 64 * KiB) await e.escrever(zeros.subarray(0, 64 * KiB));
    const t0 = Date.now();
    const r = await e.concluir('');
    assert.equal(r.size, 8 * MiB);
    assert.ok(Date.now() - t0 < 5000, 'stalled part recovered quickly');
    assert.ok(stats.senders.some((s) => s.disconnected), 'stuck connection was dropped');
    assert.equal(tg._upVoando, 0);
    await tg.disconnect();
    console.log('OK: a part stuck on a dead connection times out, the connection is replaced and the upload completes');
  }

  // 3. Cancellation while parts hang frees the slots immediately (no wait for the timeout).
  {
    const { tg } = storage({ hang: () => true });
    tg.upTimeoutMs = 60000;
    const e = tg.novoEnvio({ nome: 'cancel.bin', tamanho: 20 * MiB, cifrar: undefined, onProgress: undefined, ref: undefined });
    const writing = (async () => { for (let o = 0; o < 20 * MiB; o += 64 * KiB) await e.escrever(zeros.subarray(0, 64 * KiB)); })();
    await sleep(50);
    const t0 = Date.now();
    e.cancelar();
    await assert.rejects(writing, /cancelled/);
    assert.ok(Date.now() - t0 < 1000, 'cancel is immediate');
    await sleep(10);
    assert.equal(tg._upVoando, 0, 'slots returned after cancel');
    assert.equal(activeUploads(tg), 0);
    await tg.disconnect();
    console.log('OK: cancelling an upload with hung parts returns immediately and frees every slot');
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-pipeline-'));
  try {
    // 4. >2 GiB through the real WebDAV PUT + TelegramStorage path: every segment stays far below
    //    Telegram's part limit, parts are contiguous 512 KiB, and the next segment streams while
    //    the previous one is being finalized.
    {
      const { tg, stats } = storage({ latency: 0 });
      const index = new IndexStore(path.join(dir, 'a.json'));
      const server = new DriveServer({ index, storage: tg });
      const size = 2 * 1024 * MiB + 3 * MiB + 5;
      const res = { status: 0, writeHead(s: number) { this.status = s; }, end() {} };
      const t0 = Date.now();
      await server._put(body(size), res, '/big.bin');
      const secs = (Date.now() - t0) / 1000;
      assert.equal(res.status, 201);
      const entry = index.get('/big.bin');
      assert.equal(entry.size, size);
      assert.equal(entry.parts.length, Math.ceil(size / PART_SIZE));
      assert.equal(stats.sendFiles.length, entry.parts.length);
      for (const [k, partes] of stats.parts) {
        const n = partes.size;
        assert.ok(n <= TG_MAX_PARTS, `segment uses ${n} parts (limit ${TG_MAX_PARTS})`);
        for (let i = 0; i < n; i++) {
          const p = partes.get(i);
          assert.ok(p, `part ${i} of ${k} present`);
          if (i < n - 1) assert.equal(p.size, UP_PARTE);
          if (p.total !== null) assert.equal(p.total, n, 'fileTotalParts matches');
        }
      }
      assert.ok(stats.sendFiles.slice(0, -1).every((s) => s.big && s.parts === PART_SIZE / UP_PARTE));
      // pipelining: some part of segment N+1 was sent before segment N's sendFile finished
      const ev = stats.events;
      const firstEnd = ev.findIndex((x) => x.t === 'sendFile-end');
      const firstKey = ev[firstEnd].k;
      assert.ok(ev.slice(0, firstEnd).some((x) => x.t === 'part' && x.k !== firstKey), 'next segment streams during finalization');
      if (index._saveTimer) clearTimeout(index._saveTimer);
      await tg.disconnect();
      console.log(`OK: ${(size / MiB).toFixed(0)} MiB -> ${entry.parts.length} segments, <= ${PART_SIZE / UP_PARTE} parts each (limit ${TG_MAX_PARTS}), finalization overlapped (${secs.toFixed(1)} s simulated)`);
    }

    // 5. A segment failing during background finalization stops the upload quickly, deletes the
    //    uploaded segments, and leaves the previous version of the file in the index.
    {
      const { tg, stats } = storage({ latency: 0 });
      const index = new IndexStore(path.join(dir, 'b.json'));
      const deleted: number[] = [];
      tg.deleteMessages = async (ids) => { deleted.push(...ids); };
      const server = new DriveServer({ index, storage: tg });
      index.putFile('/keep.bin', { size: 1, parts: [{ msgId: 999, size: 1 }], mtime: Date.now() });
      const before = index.get('/keep.bin');
      const realSendFile = tg.client.sendFile.bind(tg.client);
      let calls = 0;
      tg.client.sendFile = async (peer, o) => { if (++calls === 2) { await sleep(20); throw new Error('simulated sendMedia failure'); } return realSendFile(peer, o); };
      const res = { status: 0, writeHead(s: number) { this.status = s; }, end() {} };
      await assert.rejects(server._put(body(4 * PART_SIZE), res, '/keep.bin'), /simulated sendMedia failure/);
      assert.equal(index.get('/keep.bin'), before, 'existing file untouched');
      assert.deepEqual(deleted, [1], 'only the finalized first segment is deleted');
      assert.ok(stats.sendFiles.length <= 2, 'upload stopped after the failure: ' + stats.sendFiles.length);
      assert.equal(server.active.size, 0);
      assert.equal(activeUploads(tg), 0);
      assert.equal(tg._upVoando, 0);
      if (index._saveTimer) clearTimeout(index._saveTimer);
      await tg.disconnect();
      console.log('OK: background segment failure cancels the stream, cleans up and preserves the existing file');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 6. A download chunk stuck on a dead connection is retried instead of blocking forever.
  {
    const tg = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '' });
    tg.downTimeoutMs = 100;
    let calls = 0, shaken = 0;
    const sender = { isReconnecting: false, _reconnect: async () => { shaken++; } };
    const bytes = Buffer.from('ok');
    tg.client.getSender = (async () => sender) as unknown as typeof tg.client.getSender;
    tg.client.invokeWithSender = (async () => (++calls === 1 ? new Promise(() => {}) : { bytes })) as typeof tg.client.invokeWithSender;
    tg._message = async () => ({});
    tg._localizacao = () => ({ dcId: 2, loc: {} as Api.InputDocumentFileLocation });
    const buf = await tg._getChunk({ msgId: 1 }, 0, {});
    assert.equal(buf.toString(), 'ok');
    assert.equal(buf, bytes, 'downloaded Buffers are reused without another memory copy');
    assert.equal(calls, 2);
    assert.equal(shaken, 1, 'stuck shared sender reconnected');
    tg.client.invokeWithSender = (async () => ({ bytes: Uint8Array.from([1, 2, 3]) })) as typeof tg.client.invokeWithSender;
    assert.deepEqual(await tg._getChunk({ msgId: 1 }, 0, {}), Buffer.from([1, 2, 3]));
    console.log('OK: stuck download chunk times out, reconnects and retries');
  }

  console.log('\nUPLOAD PIPELINE TESTS PASSED (simulated Telegram)');
});
