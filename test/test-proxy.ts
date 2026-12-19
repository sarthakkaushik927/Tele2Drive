// Proxy settings (#10 MTProto, #11 SOCKS5): parsing/validation, and that the GramJS client and
// the dedicated upload connections receive the proxy. Offline: no proxy or Telegram is contacted.
import { assert, executar } from './helpers.js';
import { normalizeProxy, parseProxyLink, normalizeSecret, describeProxy, FAKE_TLS_MSG } from '../src/proxy.js';
import { TelegramStorage, sistemaOperacional, validarChave } from '../src/telegram.js';
import { ConnectionTCPMTProxyAbridged } from 'telegram/network/connection/TCPMTProxy.js';
import { ConnectionTCPFull } from 'telegram/network/connection/TCPFull.js';

const HEX = '0123456789abcdef0123456789abcdef';           // 16 bytes
const B64URL = Buffer.from(HEX, 'hex').toString('base64url');
const DD = 'dd' + HEX;
const EE = 'ee' + HEX + Buffer.from('example.com').toString('hex');

type ProxySnapshot = { ip: string; port: number; secret?: string; socksType?: number; username?: string; password?: string; timeout?: number; MTProxy?: boolean };
// GramJS does not expose its configured proxy publicly. Inspect the protected fields only in this offline test.
const proxyOf = (tg: { client: object }) => (tg.client as unknown as { _proxy?: ProxySnapshot })._proxy;

executar('proxy', async () => {
  // ---------- normalizeProxy ----------
  assert.equal(normalizeProxy(undefined), undefined);
  assert.equal(normalizeProxy(null), undefined);
  assert.equal(normalizeProxy({ type: 'none', host: 'x' }), undefined);
  assert.deepEqual(normalizeProxy({ type: 'socks5', host: ' 127.0.0.1 ', port: '1080' }), { ip: '127.0.0.1', port: 1080, socksType: 5, timeout: 10 });
  assert.deepEqual(normalizeProxy({ type: 'socks5', host: 'proxy.example.com', port: 1080, username: 'me', password: 'p@ss' }),
    { ip: 'proxy.example.com', port: 1080, socksType: 5, timeout: 10, username: 'me', password: 'p@ss' });
  assert.deepEqual(normalizeProxy({ type: 'socks5', host: '[::1]', port: 9050 }), { ip: '::1', port: 9050, socksType: 5, timeout: 10 });
  assert.deepEqual(normalizeProxy({ type: 'mtproto', host: 'mt.example.org', port: 443, secret: HEX.toUpperCase() }),
    { ip: 'mt.example.org', port: 443, secret: HEX, MTProxy: true, timeout: 10 });
  const invalid: Array<[unknown, RegExp]> = [
    [{ type: 'socks5', host: '', port: 1080 }, /server is required/],
    [{ type: 'socks5', host: 'bad host', port: 1080 }, /Invalid proxy server/],
    [{ type: 'socks5', host: 'h', port: 0 }, /between 1 and 65535/],
    [{ type: 'socks5', host: 'h', port: 70000 }, /between 1 and 65535/],
    [{ type: 'socks5', host: 'h', port: '12a' }, /between 1 and 65535/],
    [{ type: 'socks5', host: 'h', port: 1, password: 'x' }, /needs a username/],
    [{ type: 'socks5', host: 'h', port: 1, username: 'u'.repeat(256) }, /too long/],
    [{ type: 'mtproto', host: 'h', port: 443 }, /secret is required/],
    [{ type: 'mtproto', host: 'h', port: 443, secret: 'abcd' }, /16 bytes/],
    [{ type: 'mtproto', host: 'h', port: 443, secret: EE }, new RegExp(FAKE_TLS_MSG.replace(/[()]/g, '\\$&'))],
    [{ type: 'http', host: 'h', port: 8080 }, /Unknown proxy type/],
    ['socks5://h:1', /Invalid proxy settings/],
  ];
  for (const [input, message] of invalid) assert.throws(() => normalizeProxy(input), (e: unknown) => e instanceof Error && 'code' in e && e.code === 'EPROXY' && message.test(e.message), JSON.stringify(input));
  console.log('OK: proxy settings validation (SOCKS5 with/without login, IPv6, MTProto, invalid input)');

  // ---------- secrets ----------
  assert.equal(normalizeSecret(HEX), HEX);
  assert.equal(normalizeSecret(B64URL), HEX, 'base64url secret -> hex');
  assert.equal(normalizeSecret(Buffer.from(HEX, 'hex').toString('base64')), HEX, 'base64 secret -> hex');
  assert.equal(normalizeSecret(DD), DD, 'dd (padded) secret accepted');
  assert.equal(normalizeSecret(Buffer.from(DD, 'hex').toString('base64url')), DD);
  assert.throws(() => normalizeSecret(EE), { message: FAKE_TLS_MSG });
  assert.throws(() => normalizeSecret(Buffer.from(EE, 'hex').toString('base64url')), { message: FAKE_TLS_MSG });
  assert.throws(() => normalizeSecret('ff' + HEX), /16 bytes/);
  assert.throws(() => normalizeSecret('not a secret!'), /hexadecimal or base64/);
  console.log('OK: MTProto secrets as hex/base64/base64url, dd accepted, ee (FakeTLS) rejected with a clear message');

  // ---------- links ----------
  assert.deepEqual(parseProxyLink(`tg://proxy?server=mt.example.org&port=443&secret=${HEX}`), { type: 'mtproto', host: 'mt.example.org', port: 443, secret: HEX });
  assert.deepEqual(parseProxyLink(`https://t.me/proxy?server=1.2.3.4&port=8443&secret=${B64URL}`), { type: 'mtproto', host: '1.2.3.4', port: 8443, secret: HEX });
  assert.deepEqual(parseProxyLink(`  https://telegram.me/proxy/?server=h.example&port=1&secret=${DD}  `), { type: 'mtproto', host: 'h.example', port: 1, secret: DD });
  assert.deepEqual(parseProxyLink('tg://socks?server=10.0.0.1&port=1080'), { type: 'socks5', host: '10.0.0.1', port: 1080 });
  assert.deepEqual(parseProxyLink('https://t.me/socks?server=s.example&port=1080&user=al%20ice&pass=p%26w'), { type: 'socks5', host: 's.example', port: 1080, username: 'al ice', password: 'p&w' });
  assert.throws(() => parseProxyLink(`tg://proxy?server=h&port=443&secret=${EE}`), { message: FAKE_TLS_MSG });
  assert.throws(() => parseProxyLink('https://example.com/proxy?server=h&port=1&secret=' + HEX), /Not a Telegram proxy link/);
  assert.throws(() => parseProxyLink('tg://resolve?domain=x'), /Not a Telegram proxy link/);
  assert.throws(() => parseProxyLink('garbage'), /Not a Telegram proxy link/);
  assert.throws(() => parseProxyLink('tg://proxy?server=h&secret=' + HEX), /between 1 and 65535/);
  console.log('OK: tg:// and t.me proxy/socks links parsed and validated');

  // ---------- describe (no secrets) ----------
  assert.equal(describeProxy({ type: 'none' }), 'direct connection');
  const d = describeProxy({ type: 'socks5', host: 'h', port: 1, username: 'u', password: 'secretpw' });
  assert.equal(d, 'SOCKS5 proxy h:1 (with login)');
  assert.ok(!describeProxy({ type: 'mtproto', host: 'h', port: 2, secret: HEX }).includes(HEX.slice(0, 8)));
  console.log('OK: proxy description never includes credentials');

  // ---------- systemVersion ----------
  assert.equal(sistemaOperacional('win32', '10.0.26100'), 'Windows 10.0.26100');
  assert.equal(sistemaOperacional('darwin', '24.1.0'), 'macOS 24.1.0');
  assert.equal(sistemaOperacional('linux', '6.8.0'), 'Linux 6.8.0');
  console.log('OK: OS reported to Telegram reflects the platform');

  // ---------- client and upload pool receive the proxy ----------
  const base = { apiId: 1, apiHash: 'a'.repeat(32), session: '' };
  const direct = new TelegramStorage(base);
  assert.equal(proxyOf(direct), undefined);
  assert.equal(direct.client._connection, ConnectionTCPFull);
  assert.equal(direct.client._initRequest.systemVersion, sistemaOperacional());

  const socks = new TelegramStorage({ ...base, proxy: { type: 'socks5', host: '127.0.0.1', port: 1080, username: 'u', password: 'p' } });
  assert.deepEqual(proxyOf(socks), { ip: '127.0.0.1', port: 1080, socksType: 5, timeout: 10, username: 'u', password: 'p' });

  const mt = new TelegramStorage({ ...base, proxy: { type: 'mtproto', host: 'mt.example.org', port: 443, secret: B64URL } });
  assert.equal(proxyOf(mt)?.secret, HEX);
  assert.equal(mt.client._connection, ConnectionTCPMTProxyAbridged, 'MTProto proxy switches the connection class');
  assert.equal(mt.client._initRequest.proxy?.address, 'mt.example.org', 'initConnection announces the proxy');

  // Already-normalized GramJS form is accepted too.
  const g = new TelegramStorage({ ...base, proxy: { ip: '127.0.0.1', port: 9050, socksType: 5 } });
  assert.equal(proxyOf(g)?.port, 9050);
  assert.throws(() => new TelegramStorage({ ...base, proxy: { type: 'mtproto', host: 'h', port: 1, secret: EE } }), { message: FAKE_TLS_MSG });

  // Dedicated upload connections are built from the client's connection class + proxy.
  for (const [tg, cls, label] of [[socks, ConnectionTCPFull, 'SOCKS5'], [mt, ConnectionTCPMTProxyAbridged, 'MTProto']] as const) {
    const conns: Array<ConnectionTCPFull | ConnectionTCPMTProxyAbridged> = [];
    tg.client.session.setDC(2, '149.154.167.50', 443);
    tg.client.getDC = async () => ({ id: 2, ipAddress: '149.154.167.50', port: 443 });
    tg.client._createExportedSender = () => ({
      async connect(conn: ConnectionTCPFull | ConnectionTCPMTProxyAbridged) { conns.push(conn); return true; },
      isConnected: () => true, async disconnect() {},
    }) as unknown as ReturnType<typeof tg.client._createExportedSender>;
    const { sender } = await tg._senderEnvio(0);
    assert.ok(sender);
    assert.equal(conns.length, 1);
    const conn = conns[0];
    assert.ok(conn instanceof cls, `${label}: upload connection uses ${cls.name}`);
    assert.deepEqual(conn._proxy, proxyOf(tg), `${label}: upload connection carries the proxy`);
    if (label === 'SOCKS5') assert.deepEqual((conn.socket as unknown as { proxy?: ProxySnapshot }).proxy, proxyOf(tg), 'socket will dial through SOCKS5');
    else assert.equal((conn as unknown as { _secret: Buffer })._secret.toString('hex'), HEX, 'MTProxy secret reaches the connection');
    tg._fecharPoolEnvio();
  }
  console.log('OK: TelegramClient and every dedicated upload connection receive the proxy');

  // validarChave validates the proxy before connecting anywhere.
  await assert.rejects(validarChave(1, 'a'.repeat(32), { type: 'mtproto', host: 'h', port: 1, secret: EE }), { message: FAKE_TLS_MSG });
  await assert.rejects(validarChave(1, 'a'.repeat(32), { type: 'socks5', host: 'h', port: 0 }), /between 1 and 65535/);
  console.log('OK: validarChave accepts a proxy and rejects invalid ones before connecting');

  console.log('\nPROXY TESTS PASSED');
});
