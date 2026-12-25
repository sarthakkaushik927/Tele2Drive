// Engine proxy wiring (#10/#11): setProxy validation, refusal during uploads, client rebuild
// with the proxy, DriveServer storage swap, secret persisted only under proxySecret, and the
// IPC/preload surface. Offline: TelegramStorage.connect is stubbed, nothing reaches the network.
import { assert, executar } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Engine } from '../src/engine.js';
import { TelegramStorage } from '../src/telegram.js';
import { FAKE_TLS_MSG } from '../src/proxy.js';
import { StringSession } from 'telegram/sessions/index.js';
import { AuthKey } from 'telegram/crypto/AuthKey.js';

const HEX = '0123456789abcdef0123456789abcdef';
const B64URL = Buffer.from(HEX, 'hex').toString('base64url');
const EE = 'ee' + HEX + '6578616d706c65';

const conexoes: object[] = [];
TelegramStorage.prototype.connect = async function () { conexoes.push(this); };

/** A syntactically valid (offline, random-key) GramJS session string. */
async function sessaoFalsa() {
  const s = new StringSession('');
  s.setDC(2, '149.154.167.50', 443);
  const k = new AuthKey();
  await k.setKey(crypto.randomBytes(256));
  s.setAuthKey(k);
  return s.save();
}

type ProxySnapshot = { ip: string; port: number; secret?: string; password?: string; MTProxy?: boolean };
type SavedConfig = { proxy?: object; proxySecret?: string };
const proxyOf = (tg: unknown) => (tg as { client: {_proxy?: ProxySnapshot} }).client._proxy;

executar('proxy engine', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-proxy-engine-'));
  const sessao = await sessaoFalsa();
  let gravacoes = 0, gravado: SavedConfig = {};
  const e = new Engine({
    dataDir: path.join(tmp, 'eng'), rclonePath: 'x',
    config: { apiId: '12345', apiHash: 'a'.repeat(32), session: sessao },
    saveConfig: (c) => { gravacoes++; gravado = JSON.parse(JSON.stringify(c)); },
  });
  try {
    // 1. Invalid settings are rejected and nothing is saved.
    await assert.rejects(e.setProxy({ type: 'mtproto', host: 'mt.example.org', port: 443, secret: EE }), { message: FAKE_TLS_MSG });
    await assert.rejects(e.setProxy({ type: 'socks5', host: 'h', port: 0 }), /between 1 and 65535/);
    await assert.rejects(e.setProxy({ type: 'http', host: 'h', port: 8080 }), /Unknown proxy type/);
    assert.equal(gravacoes, 0);
    assert.equal((e.config as SavedConfig).proxy, undefined);
    console.log('OK: invalid proxy settings rejected, nothing saved');

    // 2. Refused while an upload is running (rebuilding the client would abort it).
    const antigo = { peer: { channel: 1 }, disconnected: 0, disconnect() { this.disconnected++; } };
    e.tg = antigo as unknown as NonNullable<typeof e.tg>;
    e.status = 'montado';
    const server = { active: new Map([['x', { type: 'enviando' }]]), storage: antigo as object };
    e.server = server as unknown as NonNullable<typeof e.server>;
    await assert.rejects(e.setProxy({ type: 'socks5', host: '127.0.0.1', port: 1080 }), /Wait for the current uploads/);
    assert.equal(gravacoes, 0);
    assert.equal(e.tg, antigo);
    console.log('OK: proxy change refused during uploads');

    // 3. SOCKS5 with login: client rebuilt with the proxy, server storage swapped, password only in proxySecret.
    server.active.clear();
    const r = await e.setProxy({ type: 'socks5', host: ' 127.0.0.1 ', port: '1080', username: 'alice', password: 's3cret-pw' });
    assert.deepEqual(r, { proxy: 'SOCKS5 proxy 127.0.0.1:1080 (with login)', reconectado: true });
    assert.notEqual(e.tg, antigo);
    assert.ok(e.tg instanceof TelegramStorage);
    assert.equal(antigo.disconnected, 1, 'old client disconnected');
    assert.deepEqual(proxyOf(e.tg), { ip: '127.0.0.1', port: 1080, socksType: 5, timeout: 10, username: 'alice', password: 's3cret-pw' });
    assert.equal(e.tg.peer, antigo.peer, 'channel peer carried over');
    assert.equal(server.storage, e.tg, 'DriveServer now uses the new client');
    assert.equal(conexoes.at(-1), e.tg, 'new client connected');
    assert.deepEqual(gravado.proxy, { type: 'socks5', host: '127.0.0.1', port: 1080, username: 'alice' });
    assert.equal(gravado.proxySecret, 's3cret-pw');
    const semSegredo = JSON.stringify({ ...gravado, proxySecret: undefined, conexoesSalvas: undefined });
    assert.ok(!semSegredo.includes('s3cret-pw'), 'password stored only under the keys that main.js encrypts');
    const info = e.state().proxy;
    assert.deepEqual(info, { type: 'socks5', host: '127.0.0.1', port: 1080, username: 'alice', temSegredo: true, descricao: 'SOCKS5 proxy 127.0.0.1:1080 (with login)' });
    assert.ok(!JSON.stringify(e.state()).includes('s3cret-pw'), 'state() never carries the password');
    console.log('OK: SOCKS5 saved, client rebuilt with proxy, server storage swapped, password only in proxySecret');

    // 4. MTProto: base64url secret normalized to hex and stored only in proxySecret.
    await e.setProxy({ type: 'mtproto', host: 'mt.example.org', port: 443, secret: B64URL });
    assert.deepEqual(gravado.proxy, { type: 'mtproto', host: 'mt.example.org', port: 443 });
    assert.equal(gravado.proxySecret, HEX);
    assert.equal(proxyOf(e.tg)?.secret, HEX);
    assert.equal(proxyOf(e.tg)?.MTProxy, true);
    assert.equal(server.storage, e.tg);
    assert.ok(!JSON.stringify(e.state()).includes(HEX));
    // Same type with an empty secret keeps the stored one (the renderer never sees it).
    await e.setProxy({ type: 'mtproto', host: 'mt2.example.org', port: 8443, secret: '' });
    assert.equal(gravado.proxySecret, HEX);
    assert.equal(proxyOf(e.tg)?.ip, 'mt2.example.org');
    // ...but switching type does not reuse the other type's secret.
    await e.setProxy({ type: 'socks5', host: 'h', port: 1, username: 'u' });
    assert.equal(gravado.proxySecret, undefined, 'MTProto secret not reused as a SOCKS5 password');
    assert.equal(proxyOf(e.tg)?.password, '', 'SOCKS5 login without a password');
    console.log('OK: MTProto secret normalized to hex, kept when left empty, not reused across types');

    // 5. Back to a direct connection clears the secret.
    await e.setProxy({ type: 'none' });
    assert.deepEqual(gravado.proxy, { type: 'none' });
    assert.equal('proxySecret' in gravado, false);
    assert.equal(proxyOf(e.tg), undefined);
    assert.equal(e.state().proxy.descricao, 'direct connection');
    console.log('OK: switching back to a direct connection clears the stored secret');

    // 6. Every reconnect/login path builds the client through _newClient, which applies the proxy.
    await e.setProxy({ type: 'socks5', host: '10.0.0.2', port: 1081 });
    e._newClient(undefined);                     // what resume(), startQr() and sendCode() call
    assert.equal(proxyOf(e.tg)?.ip, '10.0.0.2');
    e._newClient('');
    assert.equal(proxyOf(e.tg)?.ip, '10.0.0.2', 'fresh login client also uses the proxy');
    // While resume() is waiting to retry, a proxy change wakes it instead of rebuilding here.
    e.status = 'reconectando';
    let acordou = 0;
    e._acordar = () => { acordou++; };
    const antes = e.tg;
    const r2 = await e.setProxy({ type: 'socks5', host: '10.0.0.3', port: 1082 });
    assert.equal(acordou, 1);
    assert.equal(e.tg, antes, 'resume loop rebuilds the client itself');
    assert.equal(r2.reconectado, false);
    e._acordar = null;
    // Logged out: settings saved, no client rebuilt.
    e.status = 'desconectado';
    const antes2 = e.tg;
    await e.setProxy({ type: 'socks5', host: '10.0.0.4', port: 1083 });
    assert.equal(e.tg, antes2);
    console.log('OK: resume/login clients use the proxy; reconnect loop is woken instead of rebuilt');

    // 7. testarProxy validates before connecting.
    await assert.rejects(e.testarProxy({ type: 'mtproto', host: 'h', port: 1, secret: EE }), { message: FAKE_TLS_MSG });
    console.log('OK: testarProxy rejects invalid settings before connecting');

    // 8. IPC surface: secret encrypted by main.js, handlers present, preload exposes them.
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    const keys = /const SECRET_KEYS = \[([^\]]*)\]/.exec(main)?.[1] || '';
    assert.ok(keys.includes("'proxySecret'"), 'proxySecret is encrypted with safeStorage');
    for (const ch of ['proxy', 'salvarProxy', 'testarProxy', 'lerLinkProxy']) {
      assert.ok(main.includes(`ipcMain.handle('${ch}'`), `main.js handles ${ch}`);
      assert.ok(preload.includes(`${ch}: call('${ch}')`), `preload exposes ${ch}`);
    }
    assert.ok(/ipcMain\.handle\('proxy', wrap\(\(\) => engine\._proxyInfo\(\)\)\)/.test(main), "'proxy' returns the renderer-safe view");
    assert.ok(/validarChave\(id, hash, engine\._proxy\(\)\)/.test(main), 'app key check goes through the proxy');
    console.log('OK: IPC handlers and preload exposures present; proxySecret in SECRET_KEYS');
  } finally {
    if (e.index._saveTimer) clearTimeout(e.index._saveTimer);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('\nPROXY ENGINE TESTS PASSED');
});
