'use strict';
// Proxy settings for the Telegram connection (upstream issues #10 MTProto proxy, #11 SOCKS5).
// The settings shape stored by the app is
//   { type: 'none' | 'socks5' | 'mtproto', host, port, username?, password?, secret? }
// and normalizeProxy() turns it into the object GramJS' TelegramClient expects as `proxy`.

const FAKE_TLS_MSG = 'FakeTLS (ee) proxy secrets are not supported yet';
const SOCKS_TIMEOUT_S = 10; // GramJS default is 5 s, too short for slow SOCKS servers

const fail = (msg) => { throw Object.assign(new Error(msg), { code: 'EPROXY' }); };

function normalizeHost(host) {
  let h = String(host == null ? '' : host).trim();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1); // [IPv6]
  if (!h) fail('Proxy server is required.');
  if (h.length > 253) fail('Proxy server name is too long.');
  const hostname = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;
  const ipv6 = /^[0-9A-Fa-f:.]+$/;
  if (!hostname.test(h) && !(h.includes(':') && ipv6.test(h))) fail(`Invalid proxy server: ${h}`);
  return h;
}

function normalizePort(port) {
  const s = String(port == null ? '' : port).trim();
  if (!/^\d{1,5}$/.test(s)) fail('Proxy port must be a number between 1 and 65535.');
  const n = Number(s);
  if (n < 1 || n > 65535) fail('Proxy port must be a number between 1 and 65535.');
  return n;
}

/**
 * MTProto proxy secret, given as hex or base64/base64url, normalized to lowercase hex.
 * Accepted: 16 bytes, or 'dd' + 16 bytes (random padding). 'ee' (FakeTLS) is rejected because
 * GramJS' TCPMTProxy cannot speak it.
 */
function normalizeSecret(secret) {
  const s = String(secret == null ? '' : secret).trim();
  if (!s) fail('MTProto proxy secret is required.');
  let bytes;
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0) bytes = Buffer.from(s, 'hex');
  else if (/^[A-Za-z0-9_\-+/]+={0,2}$/.test(s)) bytes = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  else fail('MTProto proxy secret must be hexadecimal or base64.');
  if (bytes.length > 16 && bytes[0] === 0xee) fail(FAKE_TLS_MSG);
  const ok = bytes.length === 16 || (bytes.length === 17 && bytes[0] === 0xdd);
  if (!ok) fail('MTProto proxy secret must be 16 bytes (32 hex characters), optionally prefixed with dd.');
  return bytes.toString('hex');
}

function optionalCredential(v, what) {
  if (v == null || v === '') return undefined;
  const s = String(v);
  if (Buffer.byteLength(s, 'utf8') > 255) fail(`SOCKS5 ${what} is too long (255 bytes max).`);
  return s;
}

/**
 * Validates proxy settings. Returns the GramJS proxy object, or undefined for "no proxy".
 * Throws an Error with code 'EPROXY' and a user-facing message when invalid.
 */
function normalizeProxy(input) {
  if (input == null) return undefined;
  if (typeof input !== 'object') fail('Invalid proxy settings.');
  const type = String(input.type || 'none').toLowerCase();
  if (type === 'none' || type === '') return undefined;
  const ip = normalizeHost(input.host);
  const port = normalizePort(input.port);
  if (type === 'socks5' || type === 'socks') {
    const username = optionalCredential(input.username, 'username');
    const password = optionalCredential(input.password, 'password');
    if (password && !username) fail('SOCKS5 password needs a username.');
    const out = { ip, port, socksType: 5, timeout: SOCKS_TIMEOUT_S };
    if (username) { out.username = username; out.password = password || ''; }
    return out;
  }
  if (type === 'mtproto' || type === 'mtproxy') {
    return { ip, port, secret: normalizeSecret(input.secret), MTProxy: true, timeout: SOCKS_TIMEOUT_S };
  }
  return fail(`Unknown proxy type: ${input.type}`);
}

/**
 * Parses a Telegram proxy link into validated settings ({type, host, port, ...}):
 *   tg://proxy?server=&port=&secret=      https://t.me/proxy?server=&port=&secret=
 *   tg://socks?server=&port=&user=&pass=  https://t.me/socks?server=&port=&user=&pass=
 */
function parseProxyLink(str) {
  const s = String(str == null ? '' : str).trim();
  let u;
  try { u = new URL(s); } catch { return fail('Not a Telegram proxy link.'); }
  let kind = null;
  if (u.protocol === 'tg:') kind = (u.hostname || u.pathname.replace(/^\/+/, '')).toLowerCase();
  else if ((u.protocol === 'https:' || u.protocol === 'http:') && /^(www\.)?(t\.me|telegram\.me|telegram\.dog)$/i.test(u.hostname)) kind = u.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (kind !== 'proxy' && kind !== 'socks') fail('Not a Telegram proxy link.');
  const q = u.searchParams;
  const cfg = kind === 'proxy'
    ? { type: 'mtproto', host: q.get('server'), port: q.get('port'), secret: q.get('secret') }
    : { type: 'socks5', host: q.get('server'), port: q.get('port'), username: q.get('user') || '', password: q.get('pass') || '' };
  const g = normalizeProxy(cfg); // validates (and throws the user-facing message)
  const out = { type: cfg.type, host: g.ip, port: g.port };
  if (cfg.type === 'mtproto') out.secret = g.secret;
  else if (g.username) { out.username = g.username; out.password = g.password; }
  return out;
}

/** Short description for logs and the UI; never includes secrets or passwords. */
function describeProxy(input) {
  const g = normalizeProxy(input);
  if (!g) return 'direct connection';
  return `${g.MTProxy ? 'MTProto proxy' : 'SOCKS5 proxy'} ${g.ip.includes(':') ? `[${g.ip}]` : g.ip}:${g.port}${g.username ? ' (with login)' : ''}`;
}

module.exports = { normalizeProxy, parseProxyLink, normalizeSecret, describeProxy, FAKE_TLS_MSG };
