'use strict';
// Main-thread blocking regressions: async/atomic index saves, WebDAV close() with open
// connections, and async stat in uploadFile. Offline; Telegram is simulated.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');
const { TelegramStorage } = require('../src/telegram');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readRev = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).rev;

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-mainthread-'));
  const realWriteSync = fs.writeFileSync, realWrite = fs.promises.writeFile, realStatSync = fs.statSync;
  try {
    // 1. Routine (debounced) saves never use synchronous writes, and land atomically.
    {
      const file = path.join(dir, 'a', 'index.json');
      const index = new IndexStore(file);
      let syncWrites = 0;
      fs.writeFileSync = (...a) => { syncWrites++; return realWriteSync(...a); };
      index.mkdir('/one');
      index.putFile('/one/f.bin', { size: 1, parts: [{ msgId: 1, size: 1 }] });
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
      const waits = [];
      for (let i = 0; i < 20; i++) { index.mkdir('/d' + i); clearTimeout(index._saveTimer); waits.push(index.saveAsync()); await sleep(5); }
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
      index.mkdir('/x'); clearTimeout(index._saveTimer);
      fs.promises.writeFile = async (...a) => { await sleep(80); return realWrite(...a); };
      const pending = index.saveAsync();       // snapshots the current rev, writes slowly
      await sleep(10);
      index.mkdir('/y'); clearTimeout(index._saveTimer);
      index.saveNow();                         // shutdown path: synchronous, newer
      const shutdownRev = index.rev;
      assert.equal(readRev(file), shutdownRev, 'saveNow persisted on return');
      await pending;
      fs.promises.writeFile = realWrite;
      assert.equal(readRev(file), shutdownRev, 'stale async write did not overwrite saveNow');
      assert.ok(fs.readdirSync(dir).every((n) => !n.startsWith('c.json.')), 'stale temporary file removed');
      console.log('OK: synchronous shutdown save wins over an in-flight async save');
    }

    // 4. A failed async save is reported, not thrown, and does not touch the previous file.
    {
      const file = path.join(dir, 'd.json');
      const index = new IndexStore(file);
      index.saveNow();
      const before = fs.readFileSync(file, 'utf8');
      index.mkdir('/z'); clearTimeout(index._saveTimer);
      fs.promises.writeFile = async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
      await index.saveAsync();
      fs.promises.writeFile = realWrite;
      assert.equal(index.lastSaveError.code, 'ENOSPC');
      assert.equal(fs.readFileSync(file, 'utf8'), before, 'previous index intact');
      console.log('OK: failed async save keeps the previous index and records the error');
    }

    // 5. WebDAV close() settles even with an idle keep-alive connection and a stuck in-flight PUT.
    {
      const index = new IndexStore(path.join(dir, 'e.json'));
      const storage = { novoEnvio: () => ({ async escrever() {}, async concluir() { return { msgId: 1, size: 1 }; }, cancelar() {} }), async deleteMessages() {} };
      const server = new DriveServer({ index, storage, token: 't' });
      const port = await server.listen(0);
      const agent = new http.Agent({ keepAlive: true });
      await new Promise((res, rej) => http.request({ port, host: '127.0.0.1', method: 'OPTIONS', path: '/', agent, headers: { Authorization: 'Bearer t' } }, (r) => { r.resume(); r.on('end', res); }).on('error', rej).end());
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
      clearTimeout(index._saveTimer);
      console.log('OK: WebDAV close() drops keep-alive and in-flight connections instead of hanging');
    }

    // 6. uploadFile stats the local file asynchronously.
    {
      const tg = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '' });
      const local = path.join(dir, 'local.bin');
      fs.writeFileSync(local, Buffer.alloc(1234));
      tg.peer = {};
      tg.client.sendFile = async (peer, o) => { assert.equal(o.file.size, 1234); return { id: 7 }; };
      fs.statSync = () => { throw new Error('statSync must not be used'); };
      const r = await tg.uploadFile(local, 'local.bin', '');
      fs.statSync = realStatSync;
      assert.deepEqual(r, { msgId: 7, size: 1234 });
      console.log('OK: uploadFile uses an asynchronous stat');
    }
  } finally {
    fs.writeFileSync = realWriteSync; fs.promises.writeFile = realWrite; fs.statSync = realStatSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('\nMAIN-THREAD TESTS PASSED');
})().catch((err) => { console.error(err); process.exitCode = 1; });
