'use strict';
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { DriveServer, PART_SIZE } = require('../src/webdav');
const { IndexStore } = require('../src/index-store');
const { limparCacheAntigo, cacheRemoteName, normalizeVolumeLabel } = require('../src/mount');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const MiB = 1024 * 1024;
const chunk = Buffer.alloc(MiB);

function request(size, known = true) {
  const body = Readable.from((function* () {
    for (let offset = 0; offset < size; offset += MiB) {
      yield chunk.subarray(0, Math.min(MiB, size - offset));
    }
  })());
  body.headers = known ? { 'content-length': String(size) } : {};
  return body;
}

(async () => {
  assert.equal(cacheRemoteName('123', '456'), cacheRemoteName(123, 456));
  assert.notEqual(cacheRemoteName('123', '456'), cacheRemoteName('124', '456'));
  assert.notEqual(cacheRemoteName('123', '456'), cacheRemoteName('123', '457'));
  assert.throws(() => cacheRemoteName(undefined, '456'), /verified Telegram user/);
  assert.equal(normalizeVolumeLabel('  My archive  '), 'My archive');
  assert.equal(normalizeVolumeLabel(''), 'Tele2Drive');
  assert.throws(() => normalizeVolumeLabel('\\\\server\\share'), /reserved characters/);
  assert.throws(() => normalizeVolumeLabel('x'.repeat(33)), /32 characters/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-large-'));
  const index = new IndexStore(path.join(dir, 'index.json'));
  let id = 0;
  let failAt = Infinity;
  const deleted = [];
  const storage = {
    novoEnvio({ tamanho }) {
      let bytes = 0;
      const msgId = ++id;
      return {
        async escrever(buffer) { bytes += buffer.length; },
        async concluir() {
          if (msgId === failAt) throw new Error('simulated Telegram failure');
          assert.ok(bytes <= PART_SIZE);
          if (tamanho !== null) assert.equal(bytes, tamanho);
          return { msgId, size: bytes };
        },
        cancelar() {},
      };
    },
    async deleteMessages(ids) { deleted.push(...ids); },
  };
  const server = new DriveServer({ index, storage });
  const response = () => ({ writeHead(status) { this.status = status; }, end() {} });
  try {
    const size = 2 * 1024 * MiB + 7;
    for (const known of [true, false]) {
      const name = known ? '/known.bin' : '/unknown.bin';
      const res = response();
      await server._put(request(size, known), res, name);
      assert.equal(res.status, 201);
      const entry = index.get(name);
      assert.equal(entry.size, size);
      assert.equal(entry.parts.length, Math.ceil(size / PART_SIZE));
      assert.equal(entry.parts.reduce((sum, part) => sum + part.size, 0), size);
      assert.ok(entry.parts.every((part) => part.size <= PART_SIZE));
      assert.equal(entry.parts.at(-1).size, 7);
    }
    const existing = index.get('/known.bin');
    failAt = id + 2;
    await assert.rejects(server._put(request(PART_SIZE + 1), response(), '/known.bin'), /simulated Telegram failure/);
    assert.equal(index.get('/known.bin'), existing);
    assert.deepEqual(deleted, [failAt - 1]);
    assert.equal(server.active.size, 0);
    console.log('OK: >2 GiB uploads with and without Content-Length; failed subsequent part preserves previous file');

    const cache = path.join(dir, 'cache');
    for (const name of ['clean', 'dirty', 'unknown', 'corrupt', 'active']) {
      const folder = path.join(cache, 'vfs', name);
      const metadata = path.join(cache, 'vfsMeta', name);
      fs.mkdirSync(folder, { recursive: true });
      fs.mkdirSync(metadata, { recursive: true });
      fs.writeFileSync(path.join(folder, 'data.bin'), chunk);
      if (name !== 'unknown') fs.writeFileSync(path.join(metadata, 'data.bin'), name === 'corrupt' ? '{' : JSON.stringify({ Dirty: name === 'dirty' }));
    }
    const cleanup = await limparCacheAntigo(cache, 'active');
    assert.equal(cleanup.apagados, 1);
    assert.equal(cleanup.mantidas, 3);
    assert.deepEqual(fs.readdirSync(path.join(cache, 'vfs')).sort(), ['active', 'corrupt', 'dirty', 'unknown']);
    console.log('OK: pending and unverifiable cache data preserved');
  } finally {
    clearTimeout(index._saveTimer);
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
