'use strict';
// Índice da unidade: árvore de pastas/arquivos -> mensagens do Telegram.
// Guardado em JSON local e com backup no próprio canal (ver telegram.js).
const fs = require('fs');
const path = require('path');

function norm(p) {
  p = String(p || '/').replace(/\\/g, '/');
  const parts = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}
const keyOf = (p) => norm(p).toLowerCase(); // Windows: nomes sem diferenciar maiúsculas
const parentOf = (p) => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); };
const baseOf = (p) => { const n = norm(p); return n.slice(n.lastIndexOf('/') + 1); };
/** Identifica a mensagem de uma parte: "tdc:12" (canal principal), "c123:45" (canal), "self:9" (Mensagens Salvas)... */
const tagParte = (pt) => (pt.chat ? (pt.chat.type === 'self' ? 'self' : (pt.chat.type === 'channel' ? 'c' : pt.chat.type === 'chat' ? 'g' : 'u') + pt.chat.id) + ':' + pt.msgId : 'tdc:' + pt.msgId);

class IndexStore {
  constructor(file) {
    this.file = file;
    this.nodes = new Map();   // key -> node
    this.children = new Map(); // key da pasta -> Set(key filho)
    this.rev = 0;
    this.onChange = null;
    this._saveTimer = null;
    this._saveChain = Promise.resolve();
    this._saveQueued = false;
    this._saveSeq = 0;
    this._saveGen = 0;
    this.lastSaveError = null;
    this._reset();
  }

  _reset() {
    this.carregado = false; // true once it holds real data (loaded, received or changed)
    // Kept up to date by _contar(): scanning the whole index for every deleted file or state push
    // is what made thousands of small files slow.
    this._total = { files: 0, dirs: 0, bytes: 0 };
    this._usos = new Map(); // tagParte -> how many files use that message
    this._tombs = null;
    this.nodes.clear(); this.children.clear();
    this.meta = {};
    const now = Date.now();
    this.nodes.set('/', { path: '/', type: 'dir', mtime: now, ctime: now });
    this.children.set('/', new Set());
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.fromJSON(data);
      this._limparTemporarios(data.rev || 0).catch(() => {});
      return true;
    } catch { return false; }
  }

  // Only discard abandoned snapshots that are no newer than the successfully loaded index.
  // A later or unreadable snapshot may contain changes from an interrupted save; retain it.
  async _limparTemporarios(rev) {
    const dir = path.dirname(this.file), prefix = path.basename(this.file) + '.';
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
      const suffix = entry.name.slice(prefix.length);
      if (!/^\d+\.\d+\.tmp$/.test(suffix) || suffix.startsWith(`${process.pid}.`)) continue;
      const file = path.join(dir, entry.name);
      try {
        const snapshot = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        if (snapshot.app === 'xerife-teledisco' && snapshot.version === 1 && Array.isArray(snapshot.nodes) &&
            Number.isFinite(snapshot.rev) && snapshot.rev <= rev) await fs.promises.rm(file, { force: true });
      } catch {}
    }
  }

  fromJSON(data) {
    this._reset();
    this.rev = data.rev || 0;
    this.meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
    const list = (data.nodes || []).slice().sort((a, b) => a.path.length - b.path.length);
    for (const n of list) {
      if (n.path === '/') continue;
      this._insert(n);
    }
    this.carregado = true;
  }

  toJSON() {
    return { app: 'xerife-teledisco', version: 1, rev: this.rev, savedAt: Date.now(), nodes: [...this.nodes.values()], meta: this.meta };
  }

  _tomb(k, at) {
    if (!this.meta.tombstones) this.meta.tombstones = {};
    this.meta.tombstones[k] = at;
  }

  _clearTomb(k) {
    const t = this.meta.tombstones;
    if (!t || !(k in t)) return;
    // Recounted when the object was replaced or grew elsewhere; otherwise one step per removal.
    if (!this._tombs || this._tombs.obj !== t || this._tombs.n <= 1) this._tombs = { obj: t, n: Object.keys(t).length };
    delete t[k];
    if (!--this._tombs.n) { delete this.meta.tombstones; this._tombs = null; }
  }

  /** Adds (+1) or takes away (-1) a node from the totals and from the message use counts. */
  _contar(node, sinal) {
    if (!node || node.path === '/') return;
    if (node.type === 'dir') { this._total.dirs += sinal; return; }
    this._total.files += sinal;
    this._total.bytes += sinal * (node.size || 0);
    for (const pt of node.parts || []) this._usar(pt, sinal);
  }

  _usar(pt, sinal) {
    const t = tagParte(pt), n = (this._usos.get(t) || 0) + sinal;
    if (n > 0) this._usos.set(t, n); else this._usos.delete(t);
  }

  clearTombstonesPrefix(p) {
    if (!this.meta.tombstones) return;
    const k = keyOf(p);
    const pre = k === '/' ? '/' : k + '/';
    for (const tk of Object.keys(this.meta.tombstones)) {
      if (tk === k || tk.startsWith(pre)) delete this.meta.tombstones[tk];
    }
    if (!Object.keys(this.meta.tombstones).length) delete this.meta.tombstones;
  }

  _insert(node) {
    const k = keyOf(node.path);
    const pk = keyOf(parentOf(node.path));
    if (!this.nodes.has(pk)) this.mkdirp(parentOf(node.path), true);
    this._contar(this.nodes.get(k), -1);
    this._contar(node, 1);
    this.nodes.set(k, node);
    this.children.get(pk).add(k);
    if (node.type === 'dir' && !this.children.has(k)) this.children.set(k, new Set());
  }

  changed() {
    this.rev++;
    this.carregado = true;
    // Routine saves are asynchronous: a large index written with writeFileSync blocked the main
    // thread (and with it the WebDAV server that Explorer waits on) every 500 ms of activity.
    // A running timer is left alone: restarting it on every change meant that nothing was saved
    // for as long as files kept coming. Big indexes are saved less often, at most 5 s late.
    if (!this._saveTimer) this._agendarGravacao(Math.min(5000, 500 + this.nodes.size / 20));
    if (this.onChange) this.onChange();
  }

  _agendarGravacao(ms) {
    this._saveTimer = setTimeout(() => { this._saveTimer = null; this.saveAsync(); }, ms);
  }

  /**
   * Writes the index without blocking on disk I/O. Writes are serialized (never overlap or
   * reorder) and coalesced (at most one queued behind the running one, which snapshots the
   * latest state when it starts). Atomic: temporary file + rename. Resolves when done; never rejects
   * (the error is kept in lastSaveError).
   */
  saveAsync() {
    if (this._saveQueued) return this._saveChain;
    this._saveQueued = true;
    this._saveChain = (this._saveChain || Promise.resolve()).then(async () => {
      this._saveQueued = false;
      const gen = this._saveGen || 0;
      const tmp = `${this.file}.${process.pid}.${++this._saveSeq}.tmp`;
      try {
        const data = JSON.stringify(this.toJSON());
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
        await fs.promises.writeFile(tmp, data);
        // A synchronous saveNow() ran meanwhile: its file is newer, don't overwrite it. The check
        // and the (cheap, metadata-only) rename run in the same tick, so they cannot interleave.
        if (gen !== (this._saveGen || 0)) { await fs.promises.rm(tmp, { force: true }); return; }
        fs.renameSync(tmp, this.file);
        this.lastSaveError = null;
      } catch (e) {
        this.lastSaveError = e;
        fs.promises.rm(tmp, { force: true }).catch(() => {});
      }
    });
    return this._saveChain;
  }

  /** Synchronous save (shutdown and initial load): persisted when it returns. */
  saveNow() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    this._saveGen = (this._saveGen || 0) + 1;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.toJSON()));
    fs.renameSync(tmp, this.file);
  }

  get(p) { return this.nodes.get(keyOf(p)) || null; }

  list(p) {
    const set = this.children.get(keyOf(p));
    if (!set) return [];
    return [...set].map((k) => this.nodes.get(k)).filter(Boolean);
  }

  mkdirp(p, silent) {
    const n = norm(p);
    if (n === '/') return this.nodes.get('/');
    const existing = this.get(n);
    if (existing) {
      if (existing.type !== 'dir') throw Object.assign(new Error('A file with that name already exists'), { code: 'ENOTDIR' });
      return existing;
    }
    this.mkdirp(parentOf(n), true);
    const now = Date.now();
    const node = { path: n, type: 'dir', mtime: now, ctime: now };
    this._insert(node);
    this._clearTomb(keyOf(n));
    if (!silent) this.changed(); else this.rev++;
    return node;
  }

  mkdir(p) {
    const n = norm(p);
    if (this.get(n)) throw Object.assign(new Error('Already exists'), { code: 'EEXIST' });
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('Parent folder does not exist'), { code: 'ENOENT' });
    const node = this.mkdirp(n, true);
    this.changed();
    return node;
  }

  /** Grava/atualiza arquivo. Retorna as partes antigas (para apagar no Telegram se ficarem órfãs). */
  putFile(p, { size, parts, mtime }) {
    const n = norm(p);
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('Parent folder does not exist'), { code: 'ENOENT' });
    const old = this.get(n);
    if (old && old.type === 'dir') throw Object.assign(new Error('It is a folder'), { code: 'EISDIR' });
    const now = Date.now();
    const node = { path: old ? old.path : n, type: 'file', size, parts, mtime: mtime || now, ctime: old ? old.ctime : now };
    this._insert(node);
    this._clearTomb(keyOf(n));
    this.changed();
    return old ? old.parts || [] : [];
  }

  /** Remove arquivo ou pasta (recursivo). Retorna todas as partes removidas. */
  remove(p) {
    const k = keyOf(p);
    if (k === '/') throw Object.assign(new Error('Cannot delete the root'), { code: 'EPERM' });
    const node = this.nodes.get(k);
    if (!node) throw Object.assign(new Error('Not found'), { code: 'ENOENT' });
    const removed = [];
    const now = Date.now();
    const walk = (key) => {
      const nd = this.nodes.get(key);
      if (!nd) return;
      if (nd.type === 'dir') for (const c of [...(this.children.get(key) || [])]) walk(c);
      else for (const pt of nd.parts || []) removed.push(pt);
      this._contar(nd, -1);
      this.nodes.delete(key);
      this.children.delete(key);
      this._tomb(key, now);
    };
    walk(k);
    this.children.get(keyOf(parentOf(node.path)))?.delete(k);
    this.changed();
    return removed;
  }

  /** Move/renomeia. Só mexe no índice: nada é reenviado ao Telegram. */
  move(from, to, overwrite) {
    const src = this.get(from);
    if (!src) throw Object.assign(new Error('Source does not exist'), { code: 'ENOENT' });
    const dst = norm(to);
    if (keyOf(dst) === keyOf(from) && src.path === dst) return [];
    if ((keyOf(dst) + '/').startsWith(keyOf(from) + '/') && keyOf(dst) !== keyOf(from)) {
      throw Object.assign(new Error('Cannot move a folder into itself'), { code: 'EINVAL' });
    }
    const parent = this.get(parentOf(dst));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('Destination folder does not exist'), { code: 'ENOENT' });
    let removed = [];
    const existing = this.get(dst);
    if (existing && keyOf(dst) !== keyOf(from)) {
      if (!overwrite) throw Object.assign(new Error('Destination already exists'), { code: 'EEXIST' });
      removed = this.remove(dst);
    }
    // coleta subárvore
    const items = [];
    const walk = (key) => {
      const nd = this.nodes.get(key);
      items.push(nd);
      if (nd.type === 'dir') for (const c of this.children.get(key) || []) walk(c);
    };
    const srcKey = keyOf(from);
    walk(srcKey);
    const srcPath = src.path;
    // remove da árvore
    const now = Date.now();
    for (const nd of items) { const k = keyOf(nd.path); this._contar(nd, -1); this.nodes.delete(k); this.children.delete(k); this._tomb(k, now); }
    this.children.get(keyOf(parentOf(srcPath)))?.delete(srcKey);
    // reinsere com novo caminho (pais antes dos filhos)
    for (const nd of items) {
      nd.path = dst + nd.path.slice(srcPath.length);
      this._insert(nd);
      this._clearTomb(keyOf(nd.path));
    }
    this.changed();
    return removed;
  }

  copy(from, to, overwrite) {
    const src = this.get(from);
    if (!src) throw Object.assign(new Error('Source does not exist'), { code: 'ENOENT' });
    const dst = norm(to);
    let removed = [];
    if (this.get(dst)) {
      if (!overwrite) throw Object.assign(new Error('Destination already exists'), { code: 'EEXIST' });
      removed = this.remove(dst);
    }
    const srcPath = src.path;
    const items = [];
    const walk = (key) => {
      const nd = this.nodes.get(key);
      items.push(nd);
      if (nd.type === 'dir') for (const c of this.children.get(key) || []) walk(c);
    };
    walk(keyOf(from));
    for (const nd of items) {
      const copy = JSON.parse(JSON.stringify(nd));
      copy.path = dst + nd.path.slice(srcPath.length);
      this._insert(copy); // cópia compartilha as mesmas mensagens (sem reenviar)
      this._clearTomb(keyOf(copy.path));
    }
    this.changed();
    return removed;
  }

  /** True while some file uses the message of this part (copies share messages). */
  emUso(pt) { return this._usos.has(tagParte(pt)); }

  /** Replaces one part of a file in place (its message moved to another channel). */
  trocarParte(node, i, parte) {
    this._usar(node.parts[i], -1);
    node.parts[i] = parte;
    this._usar(parte, 1);
  }

  stats() { return { ...this._total }; }
}

module.exports = { IndexStore, norm, keyOf, parentOf, baseOf, tagParte };
