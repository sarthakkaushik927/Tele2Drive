'use strict';
// Servidor WebDAV local (127.0.0.1) que expõe o índice + Telegram como sistema de arquivos.
// O rclone (com WinFsp) monta este servidor como letra de unidade no Windows.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { norm, parentOf, baseOf } = require('./index-store');
const { ControleTransferencias } = require('./transferencias');

// Telegram retains partially uploaded chunks for a limited time. Finalize smaller
// documents so a slow connection doesn't have to keep an entire 2 GB upload alive.
const PART_SIZE = 256 * 1024 * 1024;
const ENVIO_GRANDE = 10 * 1024 * 1024; // from here on (or with unknown size) a file waits for a slot
const GRANDES_JUNTOS = 3;
const FAKE_TOTAL = 1024 ** 5; // 1 PB: o Windows mostra a unidade como "infinita"

const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const hrefOf = (p, isDir) => {
  const enc = p.split('/').map((s) => encodeURIComponent(s)).join('/');
  return isDir && !enc.endsWith('/') ? enc + '/' : enc;
};

const MIME = { '.txt': 'text/plain', '.html': 'text/html', '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf', '.zip': 'application/zip' };

const tagParte = (x) => (x.chat ? `${x.chat.type[0]}${x.chat.id || ''}.${x.msgId}` : x.msgId);

class DriveServer {
  /**
   * @param {object} o
   * @param {import('./index-store').IndexStore} o.index
   * @param {object} o.storage  backend com uploadFile/readRange/deleteMessages
   * @param {string} [o.tmpDir] (não usado: o envio é direto, sem arquivo temporário)
   * @param {string} [o.token]  token Bearer exigido (rclone envia)
   * @param {(...args: unknown[]) => void} [o.log]
   * @param {() => void} [o.onActivity]
   * @param {object} [o.ganchos]
   * @param {import('./exclusoes').FilaExclusao} [o.exclusoes]  background deletions; without it they run right away
   * @param {import('./transferencias').ControleTransferencias} [o.controle]  pauses; pass one to keep them across servers
   */
  constructor({ index, storage, tmpDir, token, log, onActivity, ganchos, exclusoes, controle }) {
    this.controle = controle || new ControleTransferencias();
    this._protegidas = new Map(); // path -> version that the next DELETE must keep
    this.exclusoes = exclusoes || null;
    this._carencias = new Map(); // timer -> replaced parts waiting out carenciaApagar
    this._grandes = 0;           // large uploads running
    this._esperaGrandes = [];
    this.index = index;
    this.ganchos = ganchos || {}; // canalPara, aoCriarPasta, aoMover, antesDeApagar (pastas = canais)
    this.storage = storage;
    this.token = token || null;
    this.log = log || (() => {});
    this.onActivity = onActivity || (() => {});
    this.server = null;
    this.port = 0;
    this.carenciaApagar = 2 * 60 * 1000; // versão antiga de um arquivo substituído: apaga depois de 2 min
    this.active = new Map(); // id -> Transferencia (src/transferencias.ts)
  }

  listen(port = 0) {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => this._fail(res, e)));
      this.server.requestTimeout = 0;
      this.server.headersTimeout = 60000;
      this.server.keepAliveTimeout = 30000;
      this.server.on('error', reject);
      this.server.listen(port, '127.0.0.1', () => { this.port = this.server.address().port; resolve(this.port); });
    });
  }

  close() {
    // Replaced versions still in their grace period would otherwise stay on Telegram forever.
    if (this.exclusoes) for (const [t, parts] of this._carencias) { clearTimeout(t); this.exclusoes.adicionar(this._semUso(parts)); }
    this._carencias.clear();
    return new Promise((r) => {
      if (!this.server) return r();
      this.server.close(() => r());
      // server.close() alone waits for every keep-alive/in-flight connection (rclone keeps them
      // open), so unmount/quit could hang. Drop them: unfinished uploads are cleaned up by _put.
      if (typeof this.server.closeAllConnections === 'function') this.server.closeAllConnections();
    });
  }

  _fail(res, e) {
    const map = { ENOENT: 404, EEXIST: 412, EISDIR: 405, ENOTDIR: 409, EPERM: 403, EACCES: 403, ECANCELED: 403, EINVAL: 400 };
    const code = map[e.code] || 500;
    if (code === 500) this.log('Error:', e.stack || e.message);
    if (!res.headersSent) { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); }
    res.end(String(e.message || e));
  }

  _track(type, p, total) {
    const t = this.controle.criar(crypto.randomBytes(4).toString('hex'), type, baseOf(p), p, total);
    this.active.set(t.id, t);
    this.onActivity();
    return t;
  }
  _untrack(t, ok) {
    this.active.delete(t.id);
    this.controle.terminar(t, ok, ![...this.active.values()].some((x) => x.type === t.type && x.path === t.path));
    this.onActivity();
  }
  _progresso(t) {
    this.controle.progresso(t);
    if (Date.now() - (t.aviso || 0) > 1000) { t.aviso = Date.now(); this.onActivity(); }
  }

  /**
   * Drops paused uploads of `p` (or inside it). Nothing reads from the socket of a paused upload, so
   * Node cannot tell that rclone closed it; resuming one later would bring back an old file.
   */
  _descartarPausados(p) {
    for (const t of this.active.values()) {
      if (t.type === 'enviando' && (t.path === p || t.path.startsWith(p + '/')) && this.controle.pausada(t)) this.controle.descartar(t);
    }
  }

  /**
   * Cancelling an upload deletes the file from the mounted drive, which also sends a DELETE. When the
   * upload was replacing a file, that DELETE must not remove the version already on Telegram.
   * Returns the function that ends the protection.
   */
  protegerVersao(p) {
    const node = this.index.get(p);
    if (node && node.type === 'file') this._protegidas.set(p, this._versao(node));
    return () => this._protegidas.delete(p);
  }
  _versao(node) { return `${(node.parts || []).map(tagParte).join('-')}:${node.size}`; }

  _pathOf(req) {
    const u = new URL(req.url, 'http://x');
    let p;
    try { p = decodeURIComponent(u.pathname); } catch { p = u.pathname; }
    return norm(p);
  }

  async _handle(req, res) {
    if (this.token) {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${this.token}`) { res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }); return res.end(); }
    }
    const p = this._pathOf(req);
    res.setHeader('DAV', '1,2');
    res.setHeader('MS-Author-Via', 'DAV');
    switch (req.method) {
      case 'OPTIONS':
        res.writeHead(200, { Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK' });
        return res.end();
      case 'PROPFIND': return this._propfind(req, res, p);
      case 'PROPPATCH': return this._proppatch(req, res, p);
      case 'GET': case 'HEAD': return this._get(req, res, p);
      case 'PUT': return this._put(req, res, p);
      case 'DELETE': return this._delete(req, res, p);
      case 'MKCOL': return this._mkcol(req, res, p);
      case 'MOVE': case 'COPY': return this._moveCopy(req, res, p);
      case 'LOCK': return this._lock(req, res, p);
      case 'UNLOCK': res.writeHead(204); return res.end();
      default: res.writeHead(405); return res.end();
    }
  }

  _readBody(req) {
    return new Promise((resolve) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => resolve(Buffer.concat(ch).toString('utf8'))); });
  }

  _propXml(node) {
    const isDir = node.type === 'dir';
    const mtime = new Date(node.mtime || Date.now()).toUTCString();
    const ctime = new Date(node.ctime || node.mtime || Date.now()).toISOString();
    const name = node.path === '/' ? 'TeleDrive' : baseOf(node.path);
    let props = `<D:displayname>${esc(name)}</D:displayname><D:getlastmodified>${mtime}</D:getlastmodified><D:creationdate>${ctime}</D:creationdate>`;
    if (isDir) {
      props += '<D:resourcetype><D:collection/></D:resourcetype>';
      if (node.path === '/') {
        const used = this.index.stats().bytes;
        props += `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${FAKE_TOTAL - used}</D:quota-available-bytes>`;
      }
    } else {
      const ext = path.extname(node.path).toLowerCase();
      props += `<D:resourcetype/><D:getcontentlength>${node.size || 0}</D:getcontentlength><D:getcontenttype>${MIME[ext] || 'application/octet-stream'}</D:getcontenttype><D:getetag>"${(node.parts || []).map(tagParte).join('-')}-${node.size}"</D:getetag>`;
    }
    props += '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>';
    return `<D:response><D:href>${esc(hrefOf(node.path, isDir))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
  }

  async _propfind(req, res, p) {
    await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    const depth = req.headers.depth === '0' ? 0 : 1;
    let xml = '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">';
    xml += this._propXml(node);
    if (depth > 0 && node.type === 'dir') {
      const filhos = this.index.list(p);
      for (const c of filhos) xml += this._propXml(c);
      if (this.ganchos.aoListar) { try { this.ganchos.aoListar(filhos.filter((c) => c.type === 'file')); } catch {} }
    }
    xml += '</D:multistatus>';
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(xml);
  }

  async _proppatch(req, res, p) {
    const body = await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    // Aceita (e ignora) propriedades do Windows, respondendo OK para cada uma
    const names = [...body.matchAll(/<(?:[\w-]+:)?(Win32\w+|getlastmodified|[\w-]+)\s*(?:xmlns[^>]*)?>/g)].map((m) => m[1]).filter((n) => !['propertyupdate', 'set', 'prop', 'remove'].includes(n));
    const props = [...new Set(names)].map((n) => `<Z:${n} xmlns:Z="urn:schemas-microsoft-com:"/>`).join('');
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${esc(hrefOf(node.path, node.type === 'dir'))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
  }

  async _get(req, res, p) {
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    if (node.type === 'dir') {
      const items = this.index.list(p).map((c) => `<li><a href="${esc(hrefOf(c.path, c.type === 'dir'))}">${esc(baseOf(c.path))}${c.type === 'dir' ? '/' : ''}</a></li>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? '' : `<!doctype html><meta charset="utf-8"><h3>${esc(node.path)}</h3><ul>${items}</ul>`);
    }
    const size = node.size || 0;
    let start = 0, end = size - 1, status = 200;
    const range = req.headers.range;
    if (range && size > 0) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        if (m[1] === '') { start = Math.max(size - Number(m[2]), 0); }
        else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
        if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        status = 206;
      }
    }
    if ((node.parts || []).some((x) => x.cx) && this.ganchos.podeAbrirCifrado && !this.ganchos.podeAbrirCifrado()) {
      this.log('Encrypted file without the password on this PC:', node.path, '(enter the password in Settings > Encryption)');
      res.writeHead(403); return res.end('Encrypted file: the encryption password is missing on this PC');
    }
    if (req.method === 'GET' && this.controle.leituraRecusada(p)) { res.writeHead(403); return res.end('Download cancelled'); }
    const ext = path.extname(node.path).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': size === 0 ? 0 : end - start + 1,
      'Accept-Ranges': 'bytes',
      'Last-Modified': new Date(node.mtime).toUTCString(),
      ETag: `"${(node.parts || []).map(tagParte).join('-')}-${size}"`,
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();

    const t = this._track('baixando', node.path, end - start + 1);
    let aborted = false;
    res.on('close', () => { aborted = true; t.parar.abort(); });
    t.parar.signal.addEventListener('abort', () => { aborted = true; res.destroy(); }, { once: true });
    try {
      let partStart = 0;
      for (const part of node.parts) {
        const partEnd = partStart + part.size - 1;
        if (partEnd >= start && partStart <= end) {
          const s = Math.max(start, partStart) - partStart;
          const e = Math.min(end, partEnd) - partStart;
          for await (const buf of this.storage.readRange(part, s, e)) {
            if (aborted || (this.controle.pausada(t) && !(await this.controle.passar(t)))) break;
            t.done += buf.length;
            this._progresso(t);
            if (!res.write(buf)) await new Promise((r) => { const ok = () => { res.off('drain', ok); res.off('close', ok); r(); }; res.on('drain', ok); res.on('close', ok); });
          }
        }
        if (aborted) break;
        partStart += part.size;
      }
      res.end();
    } catch (e) {
      this.log('Failed to read', node.path, e.message);
      if (e && e.code === 'ENOENT' && !aborted && this.index.get(node.path)) {
        try {
          const manter = this.ganchos.antesDeApagar ? this.ganchos.antesDeApagar(node.path) : false;
          const removed = this.index.remove(node.path);
          this.log(`Removed missing file from index (deleted on Telegram): ${node.path}`);
          if (!manter && removed.length > 1) this._deleteOrphans(removed).catch(() => {});
        } catch {}
      }
      res.destroy(e);
    } finally { this._untrack(t, !aborted); }
  }

  async _put(req, res, p) {
    if (p === '/') { res.writeHead(405); return res.end(); }
    let parent = this.index.get(parentOf(p));
    if (!parent || parent.type !== 'dir') {
      // Some clients (rclone in direct mode) can send the file before the folder's MKCOL lands.
      // Create the missing parents instead of failing: a 409 here loses the whole upload.
      try { this.index.mkdirp(parentOf(p)); parent = this.index.get(parentOf(p)); } catch { parent = null; }
      if (parent && parent.type === 'dir') this.log('Created missing folder for upload:', parentOf(p));
    }
    if (!parent || parent.type !== 'dir') { await this._readBody(req); res.writeHead(409); return res.end('Parent folder does not exist'); }
    const existing = this.index.get(p);
    if (existing && existing.type === 'dir') { await this._readBody(req); res.writeHead(405); return res.end(); }

    // Envio direto: o que chega da unidade vai na hora para o Telegram, sem passar por arquivo no disco.
    // Large files are split into independent Telegram documents, finalized one at a time.
    this._descartarPausados(p); // rclone is sending this file again: the paused request is dead
    const name = baseOf(p);
    const cl = req.headers['content-length'];
    const total = cl !== undefined && /^\d+$/.test(cl) ? Number(cl) : null;
    const nPartes = total !== null ? Math.max(1, Math.ceil(total / PART_SIZE)) : null;
    const chave = this.ganchos.chaveCifra ? this.ganchos.chaveCifra() : null;
    const parts = [];          // finalized segments, by segment number
    // Telegram drops the parts of a file that takes too long, so large files go a few at a time.
    // Small ones never wait: they are what makes a copy of many files slow.
    const grande = total === null || total > ENVIO_GRANDE;
    const t = this._track('enviando', p, total || 0);
    const sinal = t.parar.signal;
    req.once('aborted', () => t.parar.abort());
    // Also covers a client that leaves after its whole file arrived here.
    if (res.once) res.once('close', () => { if (!res.writableFinished) t.parar.abort(); });
    if (req.aborted) t.parar.abort();
    const cancelado = () => Object.assign(new Error('Upload cancelled'), t.cancelando ? { code: 'ECANCELED' } : {});
    let comVaga = false, ok = false;
    const soltarVaga = () => { if (comVaga) { comVaga = false; this._liberarGrande(); } };
    // Returns when the upload may go on. A paused one gives its slot to the next large file.
    const liberado = async () => {
      while (!(await this.controle.passar(t)) || (grande && !comVaga)) {
        if (sinal.aborted) throw cancelado();
        t.fila = true;
        try { await this._vagaGrande(sinal); } finally { t.fila = false; }
        if (sinal.aborted) { this._liberarGrande(); throw cancelado(); }
        comVaga = true;
        if (this.controle.pausada(t)) soltarVaga();
      }
      this.onActivity();
    };
    const pausa = async () => {
      if (!this.controle.pausada(t)) return;
      soltarVaga();
      const e = envio;
      if (e && e.pausar) e.pausar(true);
      this.onActivity();
      await liberado();
      if (e && e.pausar) e.pausar(false);
    };
    let ref = null, envio = null, noEnvio = 0, nSeg = 0;
    // Segment N is finalized (wait for its last parts + messages.sendMedia, which makes Telegram
    // assemble up to 256 MiB) in the background while segment N+1 keeps streaming. At most one
    // finalization runs at a time, so ordering and memory stay bounded.
    let finalizando = null, erroFundo = null;
    const abertos = new Map();  // envio -> segment number, until finalized or cancelled
    const progresso = new Map(); // segment -> bytes acknowledged by Telegram
    const atualizar = () => {
      let n = 0;
      for (const v of progresso.values()) n += v;
      t.done = n;
      this._progresso(t);
    };
    let old;
    try {
      await liberado();
      ref = this.ganchos.canalPara ? await this.ganchos.canalPara(p) : null;
      const abrir = () => {
        const i = nSeg++;
        const tam = total !== null ? Math.min(PART_SIZE, total - i * PART_SIZE) : null;
        const multi = nPartes === null ? null : nPartes > 1;
        const nomeTg = chave ? `${crypto.randomBytes(8).toString('hex')}.tdc` : (multi || (multi === null && i > 0) ? `${name}.parte${String(i + 1).padStart(3, '0')}` : name);
        envio = this.storage.novoEnvio({ nome: nomeTg, tamanho: tam, ref, cifrar: chave, onProgress: (n) => { progresso.set(i, n); atualizar(); } });
        abertos.set(envio, i);
        noEnvio = 0;
      };
      const finalizar = async (e) => {
        const i = abertos.get(e);
        try {
          const caption = chave ? '🔒 TeleDrive (encrypted file)' : `📁 ${p}${nPartes > 1 || (nPartes === null && i > 0) ? ` (part ${i + 1}${nPartes ? '/' + nPartes : ''})` : ''}`;
          const r = await e.concluir(caption);
          const x = ref ? { msgId: r.msgId, size: r.size, chat: ref, dono: true } : { msgId: r.msgId, size: r.size };
          if (r.cx) x.cx = r.cx;
          parts[i] = x;
          progresso.set(i, r.size); atualizar();
        } finally { abertos.delete(e); }
      };
      const fechar = async () => {
        if (finalizando) await finalizando; // only one finalization in the background
        const e = envio;
        envio = null;
        finalizando = finalizar(e).catch((err) => {
          // Stop streaming the next segment right away instead of uploading it for nothing.
          erroFundo = erroFundo || err;
          if (envio) envio.cancelar();
          throw err;
        });
        finalizando.catch(() => {});
      };
      sinal.addEventListener('abort', () => { if (envio) envio.cancelar(); }, { once: true });
      for await (let chunk of req) {
        while (chunk.length) {
          if (erroFundo) throw erroFundo;
          await pausa();
          if (sinal.aborted) throw cancelado();
          if (!envio) abrir();
          const take = Math.min(chunk.length, PART_SIZE - noEnvio);
          await envio.escrever(chunk.subarray(0, take));
          noEnvio += take;
          chunk = chunk.subarray(take);
          if (noEnvio >= PART_SIZE) await fechar();
        }
      }
      await pausa();
      if (sinal.aborted) throw cancelado();
      if (envio && noEnvio > 0) await fechar();
      if (finalizando) await finalizando;
      if (sinal.aborted) throw cancelado();
      const recebido = parts.reduce((a, x) => a + x.size, 0);
      if (envio || parts.length !== nSeg || parts.some((x) => !x)) throw new Error('Upload segment missing');
      if (total !== null && recebido !== total) throw new Error(`Incomplete upload (${recebido} of ${total} bytes)`);
      // Publish only after every part has been finalized in Telegram. If indexing
      // fails (for example, the parent folder vanished), clean up the new parts.
      old = this.index.putFile(p, { size: recebido, parts });
      ok = true;
    } catch (e) {
      const motivo = t.cancelando ? cancelado() : erroFundo || e;
      for (const x of abertos.keys()) x.cancelar();
      // A segment being finalized may still land in Telegram: wait for it, then delete everything.
      if (finalizando) await finalizando.catch(() => {});
      const subidos = parts.filter(Boolean);
      if (subidos.length) this.storage.deleteMessages(subidos.map((x) => x.msgId), ref).catch(() => {});
      throw motivo;
    } finally {
      soltarVaga();
      this._untrack(t, ok);
    }

    // grava no índice e apaga a versão antiga (se ninguém mais usa)
    const size = parts.reduce((a, x) => a + x.size, 0);
    const seg = Math.max((Date.now() - t.started) / 1000, 0.1);
    this.log(`Sent to Telegram: ${p} (${(size / 1048576).toFixed(1)} MB in ${Math.round(seg)} s${chave ? ', encrypted' : ''})`);
    await this._deleteOrphans(old, this.carenciaApagar);
    res.writeHead(existing ? 204 : 201);
    res.end();
  }

  /**
   * Apaga do Telegram as mensagens que nenhum arquivo usa mais. Com 'carencia' (ms), espera antes:
   * se alguém ainda está lendo a versão antiga (ou dois envios do mesmo arquivo se cruzaram), nada quebra.
   */
  async _deleteOrphans(parts, carencia) {
    if (!parts || !parts.length) return;
    if (carencia) {
      const t = setTimeout(() => { this._carencias.delete(t); this._deleteOrphans(parts).catch(() => {}); }, carencia);
      if (t.unref) t.unref();
      this._carencias.set(t, parts);
      return;
    }
    const livres = this._semUso(parts);
    if (this.exclusoes) return this.exclusoes.adicionar(livres);
    const grupos = new Map();
    for (const x of livres) {
      const k = x.chat ? JSON.stringify(x.chat) : '';
      if (!grupos.has(k)) grupos.set(k, new Set());
      grupos.get(k).add(x.msgId);
    }
    for (const [k, ids] of grupos) {
      try { await this.storage.deleteMessages([...ids], k ? JSON.parse(k) : null); } catch (e) { this.log('Could not delete old messages', e.message); }
    }
  }

  /** Só mensagens dos canais do TeleDisco (principal e pastas) que nenhum arquivo usa; conversas importadas nunca são apagadas. */
  _semUso(parts) { return parts.filter((x) => !(x.chat && !x.dono) && !this.index.emUso(x)); }

  /** Takes a slot for a large file. An aborted wait throws and takes none. */
  async _vagaGrande(sinal) {
    if (this._grandes < GRANDES_JUNTOS) { this._grandes++; return; }
    await new Promise((resolve, reject) => { // the slot is handed over, not released
      const desistir = () => { this._esperaGrandes.splice(this._esperaGrandes.indexOf(entrar), 1); reject(new Error('Upload cancelled')); };
      const entrar = () => { sinal.removeEventListener('abort', desistir); resolve(); };
      this._esperaGrandes.push(entrar);
      sinal.addEventListener('abort', desistir, { once: true });
    });
  }
  _liberarGrande() {
    const proximo = this._esperaGrandes.shift();
    if (proximo) proximo(); else this._grandes--;
  }

  async _delete(req, res, p) {
    const node = this.index.get(p);
    if (node && this._protegidas.has(p) && this._protegidas.get(p) === this._versao(node)) {
      this._protegidas.delete(p);
      res.writeHead(204);
      return res.end();
    }
    this._descartarPausados(p);
    const manter = this.ganchos.antesDeApagar ? this.ganchos.antesDeApagar(p) : false;
    const removed = this.index.remove(p);
    if (!manter) await this._deleteOrphans(removed);
    res.writeHead(204);
    res.end();
  }

  async _mkcol(req, res, p) {
    await this._readBody(req);
    if (this.index.get(p)) { res.writeHead(405); return res.end(); }
    const parent = this.index.get(parentOf(p));
    if (!parent) { res.writeHead(409); return res.end(); }
    this.index.mkdir(p);
    if (this.ganchos.aoCriarPasta) this.ganchos.aoCriarPasta(p);
    res.writeHead(201);
    res.end();
  }

  async _moveCopy(req, res, p) {
    const destHeader = req.headers.destination;
    if (!destHeader) { res.writeHead(400); return res.end('Missing Destination'); }
    let dest;
    try { dest = norm(decodeURIComponent(new URL(destHeader, 'http://x').pathname)); } catch { res.writeHead(400); return res.end(); }
    const overwrite = (req.headers.overwrite || 'T').toUpperCase() !== 'F';
    const existed = !!this.index.get(dest);
    if (req.method === 'MOVE') this._descartarPausados(p);
    const removed = req.method === 'MOVE' ? this.index.move(p, dest, overwrite) : this.index.copy(p, dest, overwrite);
    await this._deleteOrphans(removed);
    if (this.ganchos.aoMover) this.ganchos.aoMover(p, dest, req.method === 'COPY');
    res.writeHead(existed ? 204 : 201);
    res.end();
  }

  async _lock(req, res, p) {
    await this._readBody(req);
    const token = 'opaquelocktoken:' + crypto.randomUUID();
    if (!this.index.get(p)) {
      // Windows cria arquivo vazio com LOCK antes do PUT
      const parent = this.index.get(parentOf(p));
      if (parent && parent.type === 'dir') this.index.putFile(p, { size: 0, parts: [] });
    }
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Lock-Token': `<${token}>` });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`);
  }
}

module.exports = { DriveServer, PART_SIZE };
