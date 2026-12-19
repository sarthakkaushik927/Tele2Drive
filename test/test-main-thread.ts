// Main-thread blocking regressions: async/atomic index saves, WebDAV close() with open
// connections, and async stat in uploadFile. Offline; Telegram is simulated.
import { assert, executar, sleep } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { IndexStore } from '../src/index-store.js';
import { DriveServer } from '../src/webdav.js';
import { TelegramStorage } from '../src/telegram.js';
import { Engine } from '../src/engine.js';

const readRev = (f: string): number => (JSON.parse(fs.readFileSync(f, 'utf8')) as { rev: number }).rev;

executar('main thread', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-mainthread-'));
  const realWriteSync = fs.writeFileSync, realWrite = fs.promises.writeFile, realStatSync = fs.statSync;
  const mutableFs = fs as unknown as { statSync: typeof fs.statSync };
  try {
    // A sync with no selected chats checks for changes but does not bump the index revision.
    {
      const engine = new Engine({ dataDir: path.join(dir, 'empty-sync'), rclonePath: 'x', config: {}, saveConfig: () => {} });
      let checks = 0;
      engine.buscarMudancas = async () => { checks++; };
      engine.cicloPastas = async () => { checks++; };
      const rev = engine.index.rev;
      assert.equal(await engine.sincronizar(), 0);
      assert.equal(checks, 2);
      assert.equal(engine.index.rev, rev);
      await engine.encerrar({ prazoMs: 500 });
      console.log('OK: empty chat sync avoids unnecessary index backup');
    }
    // 1. Routine (debounced) saves never use synchronous writes, and land atomically.
    {
      const file = path.join(dir, 'a', 'index.json');
      const index = new IndexStore(file);
      let syncWrites = 0;
      fs.writeFileSync = (...a) => { syncWrites++; return realWriteSync(...a); };
      index.mkdir('/one');
      index.putFile('/one/f.bin', { size: 1, parts: [{ msgId: 1, size: 1 }], mtime: Date.now() });
      await sleep(600);
      await index._saveChain;
      fs.writeFileSync = realWriteSync;
      assert.equal(syncWrites, 0, 'debounced save must not call writeFileSync');
      assert.equal(readRev(file), index.rev);
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ['index.json'], 'no temporary files left');
      console.log('OK: debounced index save is asynchronous and atomic');
    }

    // 2. Async saves are serialized and coalesced; the last state wins.
    {
      const file = path.join(dir, 'b.json');
      const index = new IndexStore(file);
      let active = 0, maxActive = 0, writes = 0;
      fs.promises.writeFile = async (...a) => { active++; writes++; maxActive = Math.max(maxActive, active); await sleep(30); try { return await realWrite(...a); } finally { active--; } };
      const waits: Array<Promise<void>> = [];
      for (let i = 0; i < 20; i++) { index.mkdir('/d' + i); if (index._saveTimer) clearTimeout(index._saveTimer); waits.push(index.saveAsync()); await sleep(5); }
      await Promise.all(waits);
      fs.promises.writeFile = realWrite;
      assert.equal(maxActive, 1, 'writes never overlap');
      assert.ok(writes > 1 && writes < 20, 'saves requested during a write are queued and coalesced: ' + writes);
      assert.equal(readRev(file), index.rev, 'latest state persisted');
      console.log(`OK: ${waits.length} save requests -> ${writes} serialized write(s), latest rev on disk`);
    }

    // 3. A synchronous saveNow() (shutdown) is never overwritten by an older in-flight async save.
    {
      const file = path.join(dir, 'c.json');
      const index = new IndexStore(file);
      index.mkdir('/x'); if (index._saveTimer) clearTimeout(index._saveTimer);
      fs.promises.writeFile = async (...a) => { await sleep(80); return realWrite(...a); };
      const pending = index.saveAsync();       // snapshots the current rev, writes slowly
      await sleep(10);
      index.mkdir('/y'); if (index._saveTimer) clearTimeout(index._saveTimer);
      index.saveNow();                         // shutdown path: synchronous, newer
      const shutdownRev = index.rev;
      assert.equal(readRev(file), shutdownRev, 'saveNow persisted on return');
      await pending;
      fs.promises.writeFile = realWrite;
      assert.equal(readRev(file), shutdownRev, 'stale async write did not overwrite saveNow');
      assert.ok(fs.readdirSync(dir).every((n) => !n.startsWith('c.json.')), 'stale temporary file removed');
      console.log('OK: synchronous shutdown save wins over an in-flight async save');
    }

    // A successful load cleans only older, complete snapshots from abandoned saves.
    {
      const file = path.join(dir, 'cleanup.json');
      const index = new IndexStore(file);
      index.mkdir('/folder'); index.saveNow();
      const snapshot = index.toJSON();
      const old = `${file}.0.1.tmp`, newer = `${file}.0.2.tmp`, unclear = `${file}.0.3.tmp`;
      fs.writeFileSync(old, JSON.stringify(snapshot));
      fs.writeFileSync(newer, JSON.stringify({ ...snapshot, rev: snapshot.rev + 1 }));
      fs.writeFileSync(unclear, '{');
      assert.equal(index.load(), true);
      await index._limparTemporarios(index.rev);
      assert.equal(fs.existsSync(old), false);
      assert.equal(fs.existsSync(newer), true);
      assert.equal(fs.existsSync(unclear), true);
      console.log('OK: stale snapshots cleaned, newer or unreadable snapshots preserved');
    }

    // 4. A failed async save is reported, not thrown, and does not touch the previous file.
    {
      const file = path.join(dir, 'd.json');
      const index = new IndexStore(file);
      index.saveNow();
      const before = fs.readFileSync(file, 'utf8');
      index.mkdir('/z'); if (index._saveTimer) clearTimeout(index._saveTimer);
      fs.promises.writeFile = async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
      await index.saveAsync();
      fs.promises.writeFile = realWrite;
      assert.equal((index.lastSaveError as NodeJS.ErrnoException | null)?.code, 'ENOSPC');
      assert.equal(fs.readFileSync(file, 'utf8'), before, 'previous index intact');
      console.log('OK: failed async save keeps the previous index and records the error');
    }

    // 5. WebDAV close() settles even with an idle keep-alive connection and a stuck in-flight PUT.
    {
      const index = new IndexStore(path.join(dir, 'e.json'));
      const storage = { novoEnvio: () => ({ async escrever() {}, async concluir() { return { msgId: 1, size: 1 }; }, cancelar() {} }), async deleteMessages() {} };
      const server = new DriveServer({ index, storage, token: 't' });
      const port = Number(await server.listen(0));
      const agent = new http.Agent({ keepAlive: true });
      await new Promise<void>((res, rej) => http.request({ port, host: '127.0.0.1', method: 'OPTIONS', path: '/', agent, headers: { Authorization: 'Bearer t' } }, (r) => { r.resume(); r.on('end', res); }).on('error', rej).end());
      const stuck = http.request({ port, host: '127.0.0.1', method: 'PUT', path: '/stuck.bin', headers: { Authorization: 'Bearer t', 'Content-Length': 1000 } });
      stuck.on('error', () => {});
      stuck.write(Buffer.alloc(10)); // never finished
      await sleep(50);
      const t0 = Date.now();
      const closed = await Promise.race([server.close().then(() => true), sleep(3000).then(() => false)]);
      assert.ok(closed, 'close() settled');
      assert.ok(Date.now() - t0 < 1000, 'close() was prompt');
      assert.equal(index.get('/stuck.bin'), null, 'aborted upload not published');
      agent.destroy();
      if (index._saveTimer) clearTimeout(index._saveTimer);
      console.log('OK: WebDAV close() drops keep-alive and in-flight connections instead of hanging');
    }

    // 6. uploadFile stats the local file asynchronously.
    {
      const tg = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '' });
      const local = path.join(dir, 'local.bin');
      fs.writeFileSync(local, Buffer.alloc(1234));
      tg.peer = {} as unknown as NonNullable<typeof tg.peer>;
      tg.client.sendFile = async (_peer, o) => {
        assert.ok(o.file && typeof o.file === 'object' && 'size' in o.file);
        assert.equal(o.file.size, 1234);
        return { id: 7 } as unknown as Awaited<ReturnType<typeof tg.client.sendFile>>;
      };
      mutableFs.statSync = () => { throw new Error('statSync must not be used'); };
      const r = await tg.uploadFile(local, 'local.bin', '');
      mutableFs.statSync = realStatSync;
      assert.deepEqual(r, { msgId: 7, size: 1234 });
      console.log('OK: uploadFile uses an asynchronous stat');
    }
  } finally {
    fs.writeFileSync = realWriteSync; fs.promises.writeFile = realWrite; mutableFs.statSync = realStatSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('\nMAIN-THREAD TESTS PASSED');
});
