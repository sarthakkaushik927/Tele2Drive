'use strict';
// Liga tudo: Telegram + índice + servidor local + montagem da unidade.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { IndexStore } = require('./index-store');
const { TelegramStorage, validarChave, testarConexao } = require('./telegram');
const { normalizeProxy, describeProxy } = require('./proxy');
const { DriveServer } = require('./webdav');
const { Mounter, winfspInstalled, freeLetters, limparCacheAntigo, mountPath } = require('./mount');
const { lerChaveEmbutida } = require('./chave-api');
const QRCode = require('qrcode');
const { importarConversas, mesclarIndices, migrarCategorias, reconciliarMensagensPrincipal } = require('./sync');
const { Pastas } = require('./pastas');
const cifra = require('./cifra');
const { FilaExclusao } = require('./exclusoes');
const { Conexoes, DIRETA } = require('./conexoes');
const { ControleTransferencias } = require('./transferencias');
const { medirPasta, medirUpload, limparUpload, esvaziarPasta, temEnviados } = require('./cache-local');

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2); // 00xx -> +xx
  if (d.length < 8) throw new Error('Incomplete number. Include the country code, e.g. +1 555 000 0000');
  return '+' + d;
}

// Races `p` against a timeout and always clears the timer (a dangling timer per call kept the
// event loop busy and delayed process exit).
const comTempo = (p, ms) => {
  let t;
  const limite = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timed out')), ms); });
  return Promise.race([Promise.resolve(p), limite]).finally(() => clearTimeout(t));
};

// UI refresh cadence. In the background (window hidden in the tray) nothing is rendered, so the
// state is rebuilt far less often; the tray tooltip/menu still follows real changes.
const EMIT_FG_MS = 250;
const EMIT_BG_MS = 5000;
// Background network work. While the window is hidden the checks are spaced out: a tray app
// should not poll Telegram every minute for hours on end.
const BUSCA_FG_MS = 60 * 1000, BUSCA_BG_MS = 5 * 60 * 1000;
const PASTAS_FG_MS = 2 * 60 * 1000, PASTAS_BG_MS = 10 * 60 * 1000;
const BACKUP_MS = 30 * 1000, BACKUP_MAX_MS = 5 * 60 * 1000; // index backup: after a quiet moment, but never later than the maximum
const RECONCILIAR_FG_MS = 5 * 60 * 1000, RECONCILIAR_BG_MS = 30 * 60 * 1000;

class Engine {
  /**
   * @param {object} o
   * @param {string} o.dataDir  pasta de dados (índice, cache, temporários)
   * @param {string} o.rclonePath
   * @param {(cfg:object)=>void} o.saveConfig  persiste config (segredos já cifrados pelo main)
   * @param {object} o.config   config atual {apiId, apiHash, session, channel, letter, cacheSizeGB, lastBackupMsgId}
   * @param {(line: string) => void} [o.log]
   * @param {(state: object) => void} [o.onState]
   */
  constructor({ dataDir, rclonePath, config, saveConfig, log, onState }) {
    this.dataDir = dataDir;
    this.config = config || {};
    this.saveConfig = saveConfig || (() => {});
    this.logLines = [];
    this.log = (...a) => {
      const line = `[${new Date().toLocaleTimeString('en-US')}] ` + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
      this.logLines.push(line); if (this.logLines.length > 300) this.logLines.shift();
      if (log) log(line);
      this._emit();
    };
    this.onState = onState || (() => {});
    this.tg = null;
    this.index = new IndexStore(path.join(dataDir, 'indice.json'));
    this.server = null;
    this.controle = new ControleTransferencias(); // here, so pauses survive a new local server
    this.mounter = new Mounter({ rclonePath, cacheDir: path.join(this._pastaCache(), 'cache'), log: this.log, pidFile: path.join(dataDir, 'rclone.pid') });
    this.segundoPlano = false;
    this._encerrado = false;
    this.mounter.onUnexpectedExit = () => { this.log('The drive was unmounted unexpectedly.'); this._emit(); };
    // #13: the PowerShell thumbnail pre-generator was removed (antivirus behaviour detection
    // quarantined its runtime-generated script). An old `miniaturas: true` setting is ignored and
    // dropped on the next config save; leftover worker files are deleted.
    delete this.config.miniaturas;
    this._limparMiniaturasAntigas();
    this.user = null;
    // reconectando | desconectado | aguardando-qr | aguardando-codigo | aguardando-senha | conectado | montado
    this.status = this.config.session && this._api() ? 'reconectando' : 'desconectado';
    this._backupTimer = null;
    this._backingUp = false;
    this.index.onChange = () => { this._scheduleBackup(); this._emit(); };
    this.pastas = new Pastas(this);
    this._conexoes = new Conexoes(this.config.conexoesSalvas, () => this._emit());
    this._conexoes.garantir(this._proxy()); // a proxy saved before the list existed
  }

  /** Onde ficam os caches (padrão: pasta de dados; a pessoa pode escolher outro disco em Opções). */
  _pastaCache() { return this.config.pastaCache || this.dataDir; }
  _limitePrevias() { const mb = this.config.cachePreviasMB; return mb === undefined || mb === null ? 1024 : Math.max(0, Number(mb) || 0); }

  async refreshLetters() { this._letters = await freeLetters(this.mounter.letter); this._emit(); return this._letters; }

  /**
   * Throttled state push. The previous trailing debounce rebuilt the whole state (an O(files x
   * folders) scan, sync disk probes) and pushed it to the window and the tray up to 10 times a
   * second during transfers, even with the window hidden. Now: at most one push per EMIT_FG_MS
   * (EMIT_BG_MS while hidden), never starved by continuous activity, and none after shutdown.
   */
  _emit() {
    if (this._encerrado || this._emitT) return;
    const intervalo = this.segundoPlano ? EMIT_BG_MS : EMIT_FG_MS;
    const espera = Math.max(0, (this._ultimoEmit || 0) + intervalo - Date.now());
    this._emitT = setTimeout(() => {
      this._emitT = null;
      if (this._encerrado) return;
      this._ultimoEmit = Date.now();
      try { this.onState(this.state()); } catch {}
    }, Math.max(espera, 16));
  }

  /** Window hidden in the tray (true) or visible (false). Slows UI pushes and background polling. */
  setSegundoPlano(oculto) {
    const v = !!oculto;
    if (v === this.segundoPlano) return;
    this.segundoPlano = v;
    if (!v) { clearTimeout(this._emitT); this._emitT = null; this._ultimoEmit = 0; this._emit(); }
  }

  /**
   * Folder list for the UI. It counts the files of every folder, so while files keep changing it
   * is reused for a while (longer when it is slow); a change to the folders themselves shows at once.
   */
  _pastasLista() {
    const c = this._cachePastas, inicio = Date.now();
    const pastas = JSON.stringify(Object.entries(this.pastas.mapa()).map(([k, e]) => [k, e.path, e.title, !!e.off]));
    if (c && c.pastas === pastas && inicio - c.at < (c.rev === this.index.rev ? 30000 : c.validade)) return c.v;
    const v = this.pastas.lista();
    this._cachePastas = { rev: this.index.rev, pastas, at: Date.now(), validade: Math.max(2000, (Date.now() - inicio) * 50), v };
    return v;
  }

  state() {
    const s = this.index.stats();
    return {
      status: this.status,
      semRede: !!this._semRede,
      user: this.user,
      hasApi: !!this._api(),
      apiKey: this.apiKeySource(),
      phone: this._phone || '',
      qr: this.qr,
      channel: this.config.channel ? { title: this.config.channel.title } : null,
      mounted: this.mounter.letter ? { letter: this.mounter.letter, mode: this.mounter.mode, path: mountPath(this.mounter.letter) } : null,
      platform: process.platform,
      letter: this.config.letter || 'T',
      cacheSizeGB: this.config.cacheSizeGB || 10,
      modoEnvio: this.config.modoEnvio === 'cache' ? 'cache' : 'direto',
      pastaCache: this._pastaCache(),
      cachePreviasMB: this._limitePrevias(),
      cifra: this._cifraInfo(),
      proxy: this._proxyInfo(),
      conexaoEscolhida: this._conexaoEscolhida(),
      conexoes: this._listaConexoes(),
      freeLetters: this._letters || [],
      winfsp: winfspInstalled(),
      rclone: this.mounter.hasRclone(),
      stats: s,
      activity: this._atividadeVisivel().map((t) => this.controle.ver(t)),
      transferencias: this.controle.resumo(),
      log: this.logLines.slice(-80),
      dataDir: this.dataDir,
      sync: this._syncInfo(),
      previas: this.tg && this.tg.previas ? this.tg.previas.info() : null,
    };
  }

  /**
   * Transferências mostradas na tela. Leituras pequenas (o Windows montando ícones/miniaturas e o
   * pré-carregador) ficam ocultas: só aparece download de verdade (cópia, abrir arquivo grande).
   */
  _atividadeVisivel() {
    if (!this.server) return [];
    return [...this.server.active.values()].filter((a) => a.type !== 'baixando' || a.done >= 8 * 1024 * 1024 || this.controle.pausada(a));
  }

  // ---------- Pause, resume and cancel transfers ----------
  _transferencia(id) {
    const t = this.server && this.server.active.get(id);
    if (!t) throw new Error('This transfer has already ended.');
    return t;
  }
  pausarTransferencia(id) { this.controle.pausar(this._transferencia(id)); this._emit(); }
  continuarTransferencia(id) { this.controle.continuar(this._transferencia(id)); this._emit(); }
  pausarTudo() {
    this.controle.pausarTudo(this._atividadeVisivel().filter((t) => t.type === 'baixando'));
    this.log('Transfers paused.');
  }
  continuarTudo() { this.controle.continuarTudo(); this.log('Transfers resumed.'); }
  limparRecentes() { this.controle.limparRecentes(); this._emit(); }

  /**
   * Cancels a transfer. rclone keeps the file of an unfinished upload in its cache and would send it
   * again, so the file is deleted through the mounted drive first. If that fails nothing changes.
   */
  async cancelarTransferencia(id) {
    const t = this._transferencia(id);
    if (t.type === 'baixando') {
      for (const x of [...this.server.active.values()]) if (x.type === t.type && x.path === t.path) this.controle.cancelar(x);
    } else {
      if (t.cancelando) return;
      t.cancelando = true;
      this._emit();
      try { await this._apagarNaoEnviado(t.path); }
      catch (e) { t.cancelando = false; this._emit(); throw e; }
      this.controle.cancelar(t);
    }
    this.log(`${t.type === 'baixando' ? 'Download' : 'Upload'} cancelled: ${t.path}`);
  }

  async _apagarNaoEnviado(p) {
    if (this.mounter.mode !== 'rclone' || !this.mounter.letter) return; // no cache behind the drive
    const desproteger = this.server.protegerVersao(p);
    const arquivo = path.join(this._raizMontada(), ...p.split('/').filter(Boolean));
    // Protected until the deletion really ends, even if it outlasts the time limit here.
    const apagado = fs.promises.unlink(arquivo).finally(desproteger);
    apagado.catch(() => {});
    try { await comTempo(apagado, 30000); }
    catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`Could not cancel the upload (${e.code || e.message}). Close the programs using this file and try again.`);
    }
  }
  _raizMontada() { return process.platform === 'win32' ? `${this.mounter.letter}:\\` : mountPath(this.mounter.letter); }

  // ---------- Proxy (#10 MTProto, #11 SOCKS5) ----------
  /**
   * Proxy settings for TelegramStorage, or null. config.proxy holds the non-secret part
   * ({type, host, port, username?}); the MTProto secret / SOCKS5 password is the top-level
   * config.proxySecret, which main.js encrypts (SECRET_KEYS).
   */
  _proxy() {
    const p = this.config.proxy;
    if (!p || !p.type || p.type === 'none') return null;
    const s = this.config.proxySecret || '';
    return p.type === 'mtproto' ? { ...p, secret: s } : { ...p, password: s || undefined };
  }

  /** Renderer-safe view of the proxy settings: never includes the secret or password. */
  _proxyInfo() {
    const p = this.config.proxy || {};
    const type = p.type === 'socks5' || p.type === 'mtproto' ? p.type : 'none';
    let descricao = 'direct connection';
    try { descricao = describeProxy(this._proxy()); } catch { descricao = 'invalid proxy settings'; }
    return { type, host: p.host || '', port: p.port || '', username: p.username || '', temSegredo: !!this.config.proxySecret, descricao };
  }

  /**
   * Validates cfg ({type, host, port, username?, password?, secret?}) into [settings, secret].
   * The renderer never receives the stored secret, so an empty secret/password with the same
   * proxy type means "keep the saved one". Throws EPROXY.
   */
  _validarProxy(cfg) {
    const atual = this.config.proxy;
    if (cfg && atual && cfg.type === atual.type && this.config.proxySecret) {
      if (cfg.type === 'mtproto' && !cfg.secret) cfg = { ...cfg, secret: this.config.proxySecret };
      if (cfg.type === 'socks5' && !cfg.password && cfg.username && cfg.username === atual.username) cfg = { ...cfg, password: this.config.proxySecret };
    }
    const type = cfg && (cfg.type === 'socks5' || cfg.type === 'mtproto') ? cfg.type : 'none';
    if (cfg && cfg.type && cfg.type !== 'none' && type === 'none') normalizeProxy(cfg); // throws "Unknown proxy type"
    if (type === 'none') return [{ type: 'none' }, ''];
    const g = normalizeProxy({ ...cfg, type });
    const settings = { type, host: g.ip, port: g.port };
    if (type === 'socks5' && g.username) settings.username = g.username;
    return [settings, type === 'mtproto' ? g.secret : (g.username ? g.password || '' : '')];
  }

  /**
   * Saves the proxy and reconnects through it. Refused while uploads run: rebuilding the client
   * would abort them. Returns { proxy, reconectado }.
   */
  async setProxy(cfg) {
    const [settings, segredo] = this._validarProxy(cfg);
    if (this._enviando()) throw new Error('Wait for the current uploads to finish before changing the proxy.');
    this.config.proxy = settings;
    if (segredo) this.config.proxySecret = segredo; else delete this.config.proxySecret;
    this._conexoes.garantir(this._proxy());
    this.config.conexaoEscolhida = true;
    this._salvarConexoes();
    const descricao = describeProxy(this._proxy());
    this.log('Telegram connection:', descricao);
    let reconectado = false;
    if (this.status === 'reconectando') {
      if (this._acordar) this._acordar(); // the resume loop rebuilds the client with the new proxy
    } else if (this.tg && this.config.session && !['desconectado', 'aguardando-qr', 'aguardando-codigo', 'aguardando-senha'].includes(this.status)) {
      const antigo = this.tg;
      this._newClient();                  // disconnects the old client, builds one with the new proxy
      this.tg.peer = antigo.peer;         // channel already resolved by ensureChannel
      if (this.server) this.server.storage = this.tg; // DriveServer captured the old client
      try {
        await comTempo(this.tg.connect(), 25000);
        reconectado = true;
      } catch (e) {
        this.log(`Could not connect through the new proxy settings yet (${e.errorMessage || e.message}). Telegram keeps retrying.`);
      }
    }
    this._emit();
    return { proxy: descricao, reconectado };
  }

  /** Checks proxy settings without saving: connects through them and asks Telegram for a login token. */
  async testarProxy(cfg) {
    const k = this._api();
    if (!k) throw new Error('App key not configured.');
    const [settings, segredo] = this._validarProxy(cfg);
    const proxy = settings.type === 'none' ? null : (settings.type === 'mtproto' ? { ...settings, secret: segredo } : { ...settings, password: segredo || undefined });
    await validarChave(k.apiId, k.apiHash, proxy);
    return true;
  }

  // ---------- Saved connections: test them, then choose one ----------
  /** False until a connection was picked (or a login made without the picker, in older versions). */
  _conexaoEscolhida() { return !!(this.config.conexaoEscolhida || this.config.session || this._proxy()); }

  _listaConexoes() {
    const ativa = this._conexoes.garantir(this._proxy());
    return { ativa, lista: this._conexoes.lista(ativa) };
  }

  _salvarConexoes() {
    const txt = this._conexoes.serializar();
    if (txt) this.config.conexoesSalvas = txt; else delete this.config.conexoesSalvas;
    this.saveConfig(this.config);
    this._emit();
  }

  conexoes() { return { escolhida: this._conexaoEscolhida(), ...this._listaConexoes() }; }

  /** Adds proxies from pasted links (string) or one typed by hand ({type, host, port, ...}). */
  adicionarConexoes(entrada) {
    const r = this._conexoes.adicionar(entrada);
    if (r.adicionadas) this._salvarConexoes();
    return { ...r, ...this.conexoes() };
  }

  removerConexao(id) {
    if (id === DIRETA) throw new Error('The direct connection cannot be removed.');
    if (id === this._listaConexoes().ativa) throw new Error('This connection is in use. Switch to another one first.');
    this._conexoes.remover(id);
    this._salvarConexoes();
    return this.conexoes();
  }

  /** Tests the given connections, or all of them, without touching the one in use. */
  async testarConexoes(ids) {
    await this._conexoes.testar((proxy) => testarConexao(proxy, this._api() || {}), Array.isArray(ids) ? ids : undefined);
    return this.conexoes();
  }

  async usarConexao(id) {
    const c = this._conexoes.obter(id);
    if (id !== this._listaConexoes().ativa) return this.setProxy(c || { type: 'none' });
    this.config.conexaoEscolhida = true;
    this._salvarConexoes();
    return { proxy: describeProxy(c), reconectado: false };
  }

  // ---------- Space used on this computer ----------
  _pastasDeUpload() { return new Set([path.resolve(this.mounter.cacheDir), path.resolve(this.dataDir, 'cache')]); }
  _pastasTemporarias() { return [path.join(this.mounter.cacheDir, 'tmp'), path.join(this.dataDir, 'temp')]; }

  async usoCache() {
    const [upload, previas, atualizacoes, ...temp] = await Promise.all([
      medirUpload(this._pastasDeUpload()),
      medirPasta(path.join(this._pastaCache(), 'previas')),
      medirPasta(path.join(this.dataDir, 'updates')),
      ...this._pastasTemporarias().map((d) => medirPasta(d)),
    ]);
    const temporarios = temp.reduce((a, x) => ({ bytes: a.bytes + x.bytes, arquivos: a.arquivos + x.arquivos }));
    return { upload, previas, temporarios, atualizacoes, total: upload.bytes + previas.bytes + temporarios.bytes + atualizacoes.bytes };
  }

  /**
   * Clears the chosen caches. Files that Telegram does not have yet are never deleted.
   * Returns { liberados (bytes), pendentes (files kept), uso (what is left) }.
   */
  async limparCaches({ upload, previas, temporarios, atualizacoes } = {}) {
    if (this._limpando) throw new Error('The caches are already being cleared.');
    this._limpando = true;
    try {
      const antes = await this.usoCache();
      if (upload) await this._limparUpload();
      if (previas) {
        if (this.tg && this.tg.previas) await this.tg.previas.limpar();
        else await esvaziarPasta(path.join(this._pastaCache(), 'previas'));
      }
      // While mounted, rclone may be writing here: leave recent files alone.
      if (temporarios) for (const d of this._pastasTemporarias()) await esvaziarPasta(d, this.mounter.letter ? 10 * 60 * 1000 : 0);
      if (atualizacoes) await esvaziarPasta(path.join(this.dataDir, 'updates'));
      const uso = await this.usoCache();
      const liberados = Math.max(0, antes.total - uso.total);
      this.log(`Caches cleared: ${(liberados / 1048576).toFixed(1)} MB freed.`);
      this._emit();
      return { liberados, pendentes: uso.upload.pendentes, uso };
    } finally { this._limpando = false; }
  }

  /**
   * rclone remembers what it has on disk, so its folder is only touched while the drive is
   * unmounted: the drive goes away for a moment and comes back on the same letter.
   */
  async _limparUpload() {
    const letra = this.mounter.mode === 'rclone' ? this.mounter.letter : null;
    if (!letra) { await limparUpload(this._pastasDeUpload()); return; }
    const emUso = this.mounter.cacheRemoteName;
    await limparUpload(this._pastasDeUpload(), emUso);
    if (!(await temEnviados(this.mounter.cacheDir, emUso))) return;
    if (this.server && this.server.active.size) throw new Error('Files are being transferred. Clear the upload cache when they finish.');
    await this.unmount();
    try { await limparUpload(this._pastasDeUpload()); }
    finally { await this.mount(letra); }
  }

  _newClient(session) {
    if (this.tg) this.tg.disconnect();
    const k = this._api();
    if (!k) throw new Error('App key not configured.');
    const lim = this._limitePrevias();
    // Every client (QR/phone login, resume/reconnect, proxy change) goes through here, so all of
    // them, and the upload connections they create, use the configured proxy.
    this.tg = new TelegramStorage({ apiId: k.apiId, apiHash: k.apiHash, session: session === undefined ? this.config.session : session, log: this.log, cacheDir: lim > 0 ? path.join(this._pastaCache(), 'previas') : null, proxy: this._proxy() });
    if (this.tg.previas) this.tg.previas.limite = lim * 1024 * 1024;
    this._carregarChave();
  }

  // ---------- Criptografia opcional dos arquivos ----------
  _carregarChave() {
    if (!this.tg) return;
    this.tg.chave = null;
    if (!this.config.chaveCifra) return;
    try {
      const k = Buffer.from(this.config.chaveCifra, 'base64');
      const cofre = this.index.meta.cifra;
      if (k.length === 32 && (!cofre || !cofre.id || cofre.id === cifra.idChave(k))) this.tg.chave = k;
    } catch {}
  }

  _cifraInfo() {
    const cofre = this.index.meta.cifra;
    const temChave = !!(this.tg && this.tg.chave);
    return { ligado: !!this.config.cifrar && temChave, existe: !!cofre, desbloqueada: temChave, precisaSenha: !!cofre && !temChave };
  }

  _guardarChave(k) {
    this.config.chaveCifra = k.toString('base64');
    if (this.tg) this.tg.chave = k;
  }

  /** Liga a criptografia dos próximos envios. 1ª vez cria a chave; depois só confere a senha. */
  async ligarCifra(senha) {
    if (!this.tg) throw new Error('Sign in to Telegram first.');
    await this.buscarMudancas().catch(() => {}); // outro PC pode já ter criado a chave
    let k;
    if (this.index.meta.cifra && this.tg.chave && !senha) k = this.tg.chave; // já desbloqueada neste PC
    else if (this.index.meta.cifra) k = cifra.abrirCofre(this.index.meta.cifra, senha);
    else {
      const r = cifra.criarCofre(senha);
      k = r.chave;
      this.index.meta.cifra = r.cofre;
      this.index.changed();
      this.log('Encryption key created. Keep the password: without it nobody can open the encrypted files.');
    }
    this._guardarChave(k);
    this.config.cifrar = true;
    this.saveConfig(this.config);
    this.log('Encryption on: the next uploaded files are encrypted.');
    this._emit();
    this._ajustarCacheCifra().catch((e) => this.log('Could not remount for encryption:', e.message));
    return this._cifraInfo();
  }

  desligarCifra() {
    this.config.cifrar = false;
    this.saveConfig(this.config);
    this.log('Encryption off for the next uploads (files already encrypted still open).');
    this._emit();
    return this._cifraInfo();
  }

  /** Outro computador: digita a senha para abrir os arquivos cifrados. */
  desbloquearCifra(senha) {
    if (!this.index.meta.cifra) throw new Error('No encrypted files in this account.');
    this._guardarChave(cifra.abrirCofre(this.index.meta.cifra, senha));
    this.saveConfig(this.config);
    this.log('Encryption password accepted: the encrypted files open on this computer now.');
    this._emit();
    this._ajustarCacheCifra().catch((e) => this.log('Could not remount for encryption:', e.message));
    return this._cifraInfo();
  }

  /**
   * Local cache policy for encryption (#12): whenever the encryption key is loaded on this
   * computer, the rclone cache must not keep plaintext copies of drive files longer than needed
   * (writes-only cache, clean copies evicted after ~1 min). Files still waiting to upload stay in
   * the cache unencrypted until they are sent; that needs OS disk encryption to protect.
   */
  _cacheProtegido() { return !!(this.tg && this.tg.chave); }

  _enviando() { return !!this.server && [...this.server.active.values()].some((a) => a.type === 'enviando'); }

  /**
   * Remounts when the encryption cache policy changed while mounted. Deferred while uploads are
   * running (rechecked by the change-check timer). Returns false | 'depois' | true.
   */
  async _ajustarCacheCifra() {
    if (this._remontandoCifra || this._encerrado) return false;
    if (this.mounter.mode !== 'rclone' || !this.mounter.letter) { this._remontarCifra = false; return false; }
    if (!!this.mounter.cifrado === this._cacheProtegido()) { this._remontarCifra = false; return false; }
    if (this._enviando()) {
      if (!this._remontarCifra) this.log('The drive switches to the encrypted cache settings after the current uploads finish.');
      this._remontarCifra = true;
      return 'depois';
    }
    this._remontarCifra = false;
    this._remontandoCifra = true;
    try {
      const L = this.mounter.letter;
      await this.unmount();
      await this.mount(L);
      return true;
    } finally { this._remontandoCifra = false; }
  }

  trocarSenhaCifra(atual, nova) {
    if (!this.index.meta.cifra) throw new Error('Encryption is not turned on yet.');
    const k = cifra.abrirCofre(this.index.meta.cifra, atual);
    this.index.meta.cifra = cifra.embrulhar(k, nova);
    this.index.changed();
    this._guardarChave(k);
    this.saveConfig(this.config);
    this.log('Encryption password changed.');
    this._emit();
    return this._cifraInfo();
  }

  /** Chave própria (avançado) tem prioridade; senão usa a embutida no app. */
  _api() {
    if (this.config.apiId && this.config.apiHash) return { apiId: this.config.apiId, apiHash: this.config.apiHash };
    return lerChaveEmbutida();
  }

  /** Which app key this install uses: one the user typed in, or the one embedded in the build. */
  apiKeySource() {
    if (this.config.apiId && this.config.apiHash) return { source: 'user', apiId: String(this.config.apiId) };
    const k = lerChaveEmbutida();
    return k ? { source: 'builtin', apiId: String(k.apiId) } : { source: 'none', apiId: null };
  }

  /**
   * Saves a user-supplied Telegram app key. The existing session was created with the old
   * key, so it is dropped: the next login uses the new one. Returns { apiId }.
   */
  async setApiKey(apiId, apiHash) {
    const id = String(apiId || '').trim();
    const hash = String(apiHash || '').trim().toLowerCase();
    if (!/^\d{5,12}$/.test(id)) throw new Error('api_id must be 5 to 12 digits.');
    if (!/^[0-9a-f]{32}$/.test(hash)) throw new Error('api_hash must be 32 hexadecimal characters (0-9, a-f).');
    const mudou = String(this.config.apiId || '') !== id || String(this.config.apiHash || '') !== hash;
    this.config.apiId = id;
    this.config.apiHash = hash;
    if (mudou && this.config.session) await this.logout();
    else { this.saveConfig(this.config); this._emit(); }
    return { apiId: id };
  }

  /** Goes back to the key embedded in this build (if any). Drops the session when it changes. */
  async clearApiKey() {
    if (!this.config.apiId && !this.config.apiHash) return true;
    delete this.config.apiId;
    delete this.config.apiHash;
    if (this.config.session) await this.logout();
    else { this.saveConfig(this.config); this._emit(); }
    return true;
  }

  // ---------- Login por QR Code ----------
  async startQr() {
    if (this._qrCancel) return; // já rodando
    if (this.status === 'reconectando') return; // ainda entrando com o login salvo
    const cancel = { cancelled: false };
    this._qrCancel = cancel;
    try {
      this._newClient('');
      await this.tg.connect();
      this.status = 'aguardando-qr';
      this._emit();
      const r = await this.tg.qrLogin(async (url, expires) => {
        if (cancel.cancelled) return;
        const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#04121a', light: '#ffffff' } });
        this.qr = { dataUrl, expires };
        this._emit();
      }, cancel);
      this.qr = null;
      if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
      await this._afterLogin();
      return r;
    } catch (e) {
      this.qr = null;
      if (e.cancelled) return { cancelled: true };
      if (this.status === 'aguardando-qr') this.status = 'desconectado';
      this._emit();
      throw e;
    } finally {
      if (this._qrCancel === cancel) this._qrCancel = null;
    }
  }

  cancelQr() {
    const c = this._qrCancel;
    if (!c) return;
    c.cancelled = true;
    if (c.wake) c.wake();
    this._qrCancel = null;
    this.qr = null;
    if (this.status === 'aguardando-qr') this.status = 'desconectado';
    this._emit();
  }

  /**
   * Ao abrir o app: entra com o login salvo. Sem internet (PC acabou de ligar), tenta de novo sozinho
   * até conseguir. Só pede login de novo se o Telegram disser que a sessão foi encerrada.
   */
  async resume() {
    if (!this._api() || !this.config.session) { this.log(`No saved login (key: ${this._api() ? 'ok' : 'missing'}, session: ${this.config.session ? 'ok' : 'empty'}). Showing login.`); this.status = 'desconectado'; this._emit(); return false; }
    this.log('Signing in with the saved login...');
    this.status = 'reconectando';
    this._emit();
    for (let t = 0; this.status === 'reconectando' && !this._encerrado; t++) {
      try {
        this._newClient();
        await comTempo(this.tg.connect(), 25000);
        const r = await comTempo(this.tg.sessaoValida(), 25000);
        if (r === false) {
          this.log('Telegram ended this session (removed under Devices?). Sign in again.');
          this.config.session = ''; this.saveConfig(this.config);
          this.status = 'desconectado'; this._emit();
          return false;
        }
        if (this.status !== 'reconectando') return false;
        await this._afterLogin();
        return true;
      } catch (e) {
        if (this.status !== 'reconectando' || this._encerrado) return false;
        const seg = Math.min(5 * (t + 1), 30);
        this._semRede = true;
        this.log(`No connection to Telegram (${e.errorMessage || e.message}). Retrying in ${seg}s...`);
        this._emit();
        await new Promise((res) => {
          const t = setTimeout(() => { this._acordar = null; res(); }, seg * 1000);
          this._acordar = () => { clearTimeout(t); this._acordar = null; res(); };
        });
      } finally { this._semRede = this.status === 'reconectando' && this._semRede; }
    }
    return false;
  }

  /** "Entrar com outra conta" enquanto reconecta. */
  pararReconexao() {
    if (this.status !== 'reconectando') return;
    this.status = 'desconectado';
    if (this._acordar) this._acordar();
    if (this.tg) this.tg.disconnect();
    this._emit();
  }

  async sendCode(phone) {
    phone = normalizaTelefone(phone);
    this.cancelQr();
    this._newClient('');
    await this.tg.connect();
    const r = await this.tg.sendCode(phone);
    this.status = 'aguardando-codigo';
    this.log('Code sent to', phone, r.viaApp ? '(in the Telegram app)' : '(by SMS)');
    this._emit();
    return r;
  }

  async signIn(code) {
    const r = await this.tg.signIn(code);
    if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
    await this._afterLogin();
    return r;
  }

  async checkPassword(pw) {
    await this.tg.checkPassword(pw);
    await this._afterLogin();
    return { ok: true };
  }

  async _afterLogin() {
    this.qr = null;
    this.config.session = this.tg.sessionString();
    // com tempo limite: se o Telegram não responder (ex.: app fechado à força há pouco), tenta de novo
    this.user = await comTempo(this.tg.me(), 30000);
    this.log('Signed in as', this.user.name || this.user.phone);
    const ch = await comTempo(this.tg.ensureChannel(this.config.channel), 60000);
    if (ch.created) this.log('Private channel created:', ch.title);
    else this.log('Using channel:', ch.title || this.config.channel?.title);
    this.config.conexaoEscolhida = true; // logging out later does not ask again
    this.config.channel = { id: ch.id, hash: ch.hash, title: ch.title || this.config.channel?.title || 'TeleDrive' };
    this.saveConfig(this.config);
    await this._loadIndex(ch.created);
    this._carregarChave();
    if (this.index.meta.cifra && !this.tg.chave) this.log('This account has encrypted files: enter the password in Settings > Encryption to open them on this computer.');
    this.status = 'conectado';
    await this._startServer();
    this._iniciarTimers();
    this._emit();
    if (this.onLoggedIn) this.onLoggedIn();
  }

  async _loadIndex(fresh) {
    // Revision 0 was never changed: older versions left such an empty file when they closed before
    // signing in. Trusting it would hide every file and then back the empty index up to Telegram.
    const hasLocal = this.index.load() && this.index.rev > 0;
    if (fresh) { if (!hasLocal) this.index.saveNow(); return; }
    try {
      const remoto = await this.tg.findLatestIndex(hasLocal ? this.config.lastBackupMsgId : null);
      if (remoto && !remoto.igual) {
        if (!hasLocal) {
          this.index.fromJSON(remoto.data);
          this.index.saveNow();
          this._gravarBase(remoto.data);
          this.config.lastBackupMsgId = remoto.msgId;
          this.saveConfig(this.config);
          this.log(`Index restored from Telegram (${this.index.stats().files} files).`);
        } else this._aplicarRemoto(remoto);
      }
    } catch (e) { this.log('Could not read the index from the channel:', e.message); }
    migrarCategorias(this.index, this.log);
    this.log(`Index: ${this.index.stats().files} files, ${this.index.stats().dirs} folders.`);
  }

  // ---------- Vários computadores: o índice no canal é mesclado com o local ----------
  _arqBase() { return path.join(this.dataDir, 'indice-base.json'); }
  _lerBase() { try { return JSON.parse(fs.readFileSync(this._arqBase(), 'utf8')); } catch { return null; } }
  /** Async and serialized: the base copy is as large as the index and is written after every backup. */
  _gravarBase(json) {
    const txt = JSON.stringify(json), arq = this._arqBase(), tmp = arq + '.tmp';
    this._filaBase = (this._filaBase || Promise.resolve())
      .then(() => fs.promises.writeFile(tmp, txt))
      .then(() => fs.promises.rename(tmp, arq))
      .catch(() => {});
    return this._filaBase;
  }

  /** Junta o índice que outro computador salvou no canal com o deste computador. */
  _aplicarRemoto(remoto) {
    if (this.config.lastBackupMsgId && remoto.msgId <= this.config.lastBackupMsgId) return;
    const prevParts = [];
    for (const n of this.index.nodes.values()) {
      if (n.type === 'file') for (const pt of n.parts || []) if (!pt.chat || pt.dono) prevParts.push(pt);
    }
    const { json, igualAoRemoto } = mesclarIndices(this._lerBase(), this.index.toJSON(), remoto.data);
    const antes = this.index.stats().files;
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(remoto.data);
    this.config.lastBackupMsgId = remoto.msgId;
    this.saveConfig(this.config);
    if (!igualAoRemoto) this.index.changed(); // envia a versão juntada
    if (prevParts.length) this.apagarOrfas(prevParts).catch(() => {});
    this._carregarChave();
    const depois = this.index.stats().files;
    this.log(`Changes from another computer applied (${depois - antes >= 0 ? '+' : ''}${depois - antes} files).`);
    this._emit();
  }

  _serial(fn) {
    const r = (this._fila || Promise.resolve()).then(fn, fn);
    this._fila = r.catch(() => {});
    return r;
  }

  /** Procura no canal um índice mais novo salvo por outro computador. */
  buscarMudancas() {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return false;
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      this._ultimaBusca = Date.now();
      if (!remoto || remoto.igual) { this._emit(); return false; }
      this._aplicarRemoto(remoto);
      return true;
    });
  }

  // ---------- Sincronização com as conversas do Telegram ----------
  _syncInfo() {
    const sy = this.index.meta.sync || {};
    const chats = Object.values(sy.chats || {});
    return {
      rodando: !!this._sync, progresso: this._syncProg || null, ultimo: sy.ultimo || null,
      marcadas: chats.filter((c) => c.on).length, auto: this.config.syncAuto !== false, ultimaBusca: this._ultimaBusca || null,
      modo: this.config.syncModo === 'horario' ? 'horario' : 'intervalo', intervaloMin: this._intervaloSync(), horario: this.config.syncHorario || '03:00',
      proxima: this._proximaSync(),
      pastas: this._pastasLista(),
    };
  }

  async listarConversas() {
    if (!this.tg) throw new Error('Sign in to Telegram first.');
    const pastaIds = new Set(Object.values(this.index.meta.pastas || {}).map((e) => String(e.ref.id)));
    const lista = (await this.tg.listarConversas()).filter((c) => !(c.ref.type === 'channel' && (pastaIds.has(String(c.ref.id)) || (c.kind === 'canal' && c.criador && c.privado))));
    const salvas = this.index.meta.sync?.chats;
    for (const c of lista) {
      const s = salvas?.[c.key];
      c.on = s ? !!s.on : (!salvas && (c.kind === 'salvas' || c.criador)); // 1ª vez: Mensagens Salvas + o que é seu
      c.jaSincronizada = !!(s && s.lastId);
    }
    return lista;
  }

  _intervaloSync() { return Math.max(5, Math.min(24 * 60, Number(this.config.syncIntervaloMin) || 15)); }

  /** Quando será a próxima sincronização automática (ms), ou null se desligada. */
  _proximaSync() {
    if (this.config.syncAuto === false) return null;
    const ultimo = this._ultimaAuto || this.index.meta.sync?.ultimo || 0;
    if (this.config.syncModo === 'horario') {
      const [h, m] = String(this.config.syncHorario || '03:00').split(':').map(Number);
      const hoje = new Date(); hoje.setHours(h || 0, m || 0, 0, 0);
      let alvo = hoje.getTime();
      if (ultimo >= alvo || Date.now() - alvo > 6 * 3600 * 1000) alvo += 24 * 3600 * 1000; // já feita hoje (ou muito atrasada: amanhã)
      return alvo;
    }
    return Math.max(ultimo + this._intervaloSync() * 60 * 1000, this._inicioTimers ? this._inicioTimers + 20 * 1000 : 0);
  }

  salvarSync({ conversas, auto, modo, intervaloMin, horario }) {
    if (modo !== undefined) this.config.syncModo = modo === 'horario' ? 'horario' : 'intervalo';
    if (intervaloMin !== undefined) this.config.syncIntervaloMin = Math.max(5, Math.min(24 * 60, Number(intervaloMin) || 15));
    if (horario !== undefined && /^\d{1,2}:\d{2}$/.test(String(horario))) this.config.syncHorario = String(horario).padStart(5, '0');
    if (modo !== undefined || intervaloMin !== undefined || horario !== undefined) this.saveConfig(this.config);
    const meta = this.index.meta;
    meta.sync = meta.sync || {};
    meta.sync.chats = meta.sync.chats || {};
    for (const c of conversas || []) {
      const old = meta.sync.chats[c.key];
      if (old && !!old.on === !!c.on && old.title === c.title) continue;
      if (!old && !c.on) continue;
      meta.sync.chats[c.key] = { ...(old || {}), key: c.key, title: c.title, kind: c.kind, ref: c.ref, on: !!c.on, at: Date.now() };
    }
    if (auto !== undefined) { this.config.syncAuto = !!auto; this.saveConfig(this.config); }
    this.index.changed();
    return this._syncInfo();
  }

  /** Traz para a unidade os arquivos novos das conversas marcadas. */
  sincronizar() {
    if (this._sync) return this._sync;
    this._sync = (async () => {
      try {
        await this.buscarMudancas().catch((e) => this.log('Could not check for changes:', e.message));
        await this.cicloPastas(true).catch((e) => this.log('Folders:', e.errorMessage || e.message));
        const chats = Object.values(this.index.meta.sync?.chats || {}).filter((c) => c.on);
        if (!chats.length) return 0;
        this.log(`Sincronizando ${chats.length} conversa(s)...`);
        this._emit();
        const n = await importarConversas(this.tg, this.index, chats, {
          log: this.log,
          progresso: (pr) => { this._syncProg = pr; this._emit(); },
          cancelado: () => this._parando,
        });
        this.index.meta.sync.ultimo = Date.now();
        this.index.changed();
        this.log(`Sync finished: ${n} new file(s) in the drive (Telegram folder).`);
        return n;
      } catch (e) {
        this.log('Sync failed:', e.errorMessage || e.message);
        throw e;
      } finally { this._sync = null; this._syncProg = null; this._emit(); }
    })();
    return this._sync;
  }

  _iniciarTimers() {
    this._pararTimers();
    this._parando = false;
    this._tBusca = setInterval(() => {
      if (this._encerrado) return;
      if (this._remontarCifra) this._ajustarCacheCifra().catch((e) => this.log('Could not remount for encryption:', e.message));
      if (this._sync) return;
      if (Date.now() - (this._ultimaBusca || 0) < (this.segundoPlano ? BUSCA_BG_MS : BUSCA_FG_MS) - 1000) return;
      this.buscarMudancas().catch((e) => this.log('Change check failed:', e.message));
    }, BUSCA_FG_MS);
    // sincronização automática: a cada X minutos ou todo dia num horário (Sincronizar > agenda)
    this._inicioTimers = Date.now();
    const auto = () => {
      const prox = this._proximaSync();
      if (prox === null || Date.now() < prox || this._sync || !this._syncInfo().marcadas) return;
      this._ultimaAuto = Date.now();
      this.sincronizar().catch(() => {});
    };
    this._tSync = setInterval(auto, 30 * 1000);
    this._tSync1 = setTimeout(auto, 21 * 1000);
    const pastas = () => {
      if (this._sync || this._encerrado || this._cicloRodando) return;
      if (Date.now() - (this._ultimoCiclo || 0) < (this.segundoPlano ? PASTAS_BG_MS : PASTAS_FG_MS) - 1000) return;
      this._cicloRodando = true;
      this._ultimoCiclo = Date.now();
      this.cicloPastas(false).catch((e) => this.log('Folders:', e.errorMessage || e.message)).finally(() => { this._cicloRodando = false; });
    };
    this._tPastas = setInterval(pastas, PASTAS_FG_MS);
    this._tPastas1 = setTimeout(pastas, 10 * 1000);
  }

  /** Pastas = canais: cria canais de pastas novas, detecta canais novos, traz o que chegou nos canais. */
  cicloPastas(completo) {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return;
      const meta = this.index.meta;
      if (!meta.pastasMigradas) { // versões antigas: as pastas que já existiam também ganham canal
        for (const n of this.index.list('/')) if (n.type === 'dir') { const t = this.pastas.topo(n.path); if (t) this.pastas.pendentes.add(t); }
        meta.pastasMigradas = true;
        this.index.changed();
      }
      await this.pastas.processarPendentes();
      await this.pastas.detectar();
      await this.pastas.importar();
      const deviaReconciliar = completo || !this._ultimaReconciliacao || (Date.now() - this._ultimaReconciliacao >= (this.segundoPlano ? RECONCILIAR_BG_MS : RECONCILIAR_FG_MS));
      if (deviaReconciliar) {
        this._ultimaReconciliacao = Date.now();
        await this.pastas.verificarApagados();
        await reconciliarMensagensPrincipal(this.tg, this.index, this.log, (p) => this.apagarOrfas(p));
      }
      this._emit();
    });
  }

  esquecerPasta(chave) {
    const r = this.pastas.esquecer(chave);
    this._emit();
    return this._syncInfo();
  }

  reativarPasta(chave) {
    const e = this.pastas.reativar(chave);
    this.log(`Folder ${e.path} back in the drive (channel "${e.title}").`);
    this.cicloPastas(false).catch(() => {});
    return this._syncInfo();
  }

  /** Apaga do Telegram as mensagens que nenhum arquivo usa mais (só nos canais do TeleDisco). */
  async apagarOrfas(partes) { if (this.server && partes && partes.length) await this.server._deleteOrphans(partes); }

  _pararTimers() {
    this._parando = true;
    clearInterval(this._tBusca); clearInterval(this._tSync); clearTimeout(this._tSync1); clearInterval(this._tPastas); clearTimeout(this._tPastas1);
    this._tBusca = this._tSync = this._tSync1 = this._tPastas = this._tPastas1 = null;
  }

  async _startServer() {
    if (this.server) return;
    this.token = crypto.randomBytes(24).toString('hex');
    const pa = this.pastas;
    this.exclusoes = new FilaExclusao({
      // this.tg on purpose: changing the proxy replaces the client.
      apagar: (ids, canal) => comTempo(this.tg.deleteMessages(ids, canal), 60000),
      emUso: (parte) => this.index.emUso(parte),
      log: this.log,
      arquivo: path.join(this.dataDir, 'exclusoes.json'),
      conta: String(this.config.channel?.id || ''),
    });
    this.server = new DriveServer({
      exclusoes: this.exclusoes, controle: this.controle,
      index: this.index, storage: this.tg, token: this.token, log: this.log, onActivity: () => this._emit(),
      ganchos: { chaveCifra: () => (this.config.cifrar && this.tg && this.tg.chave) || null, podeAbrirCifrado: () => !!(this.tg && this.tg.chave), canalPara: (p) => pa.canalPara(p), aoCriarPasta: (p) => pa.aoCriarPasta(p), aoMover: (a, b, c) => pa.aoMover(a, b, c), antesDeApagar: (p) => pa.antesDeApagar(p), aoListar: (arqs) => { if (this.tg) this.tg.preaquecer(arqs); } },
    });
    await this.server.listen(0);
    this.log('Local server ready on port', this.server.port);
  }

  async mount(letter) {
    if (!this.server) throw new Error('Sign in to Telegram first.');
    if (this.mounter.letter) return this.state();
    if (letter) { this.config.letter = letter; this.saveConfig(this.config); }
    else {
      // automático: usa a letra salva (padrão T) ou a primeira livre a partir do fim
      const livres = await freeLetters();
      const pref = this.config.letter || 'T';
      if (!livres.includes(pref) && livres.length) { this.config.letter = livres.includes('T') ? 'T' : livres[livres.length - 1]; this.saveConfig(this.config); }
    }
    const r = await this.mounter.mount({ letter: this.config.letter || 'T', port: this.server.port, token: this.token, label: this.config.volumeLabel || 'TeleDrive', cacheSizeGB: this.config.cacheSizeGB, comCache: this.config.modoEnvio === 'cache', userId: this.user?.id, channelId: this.config.channel?.id, cifrado: this._cacheProtegido(), apagarAposEnvio: this.config.apagarAposEnvio !== false });
    this.status = 'montado';
    this._limparDisco(r.mode === 'rclone');
    this.log(`Drive ${mountPath(r.letter)} mounted (${r.mode === 'rclone' ? 'full mode' : 'native mode'}).`);
    this._emit();
    return this.state();
  }

  /** Libera espaço: caches antigos do rclone e arquivos temporários de versões anteriores. */
  async _limparDisco(emUso) {
    try {
      // no modo com cache, a pasta da montagem atual é a mais nova: mantém só ela
      const manter = emUso ? this.mounter.cacheRemoteName : null;
      const dirs = new Set([path.join(this.mounter.cacheDir), path.join(this.dataDir, 'cache')]);
      let total = { apagados: 0, bytes: 0, mantidas: 0 };
      for (const d of dirs) { const r = await limparCacheAntigo(d, manter); total.apagados += r.apagados; total.bytes += r.bytes; total.mantidas += r.mantidas; }
      if (total.apagados) this.log(`Disk space freed: ${(total.bytes / 1073741824).toFixed(1)} GB of old cache deleted.`);
      if (total.mantidas) this.log(`${total.mantidas} old cache folder(s) have unfinished uploads; kept on disk.`);
      await fs.promises.rm(path.join(this.dataDir, 'temp'), { recursive: true, force: true }).catch(() => {});
    } catch (e) { this.log('Could not clean the old cache:', e.message); }
  }

  async unmount() {
    await this.mounter.unmount();
    if (this.status === 'montado') this.status = 'conectado';
    this.log('Drive unmounted.');
    this._emit();
  }

  async limparPrevias() {
    if (this.tg && this.tg.previas) await this.tg.previas.limpar();
    this.log('Read cache cleared.');
    this._emit();
  }

  /** Files left by the removed thumbnail pre-generator (#13). Never written again. */
  _limparMiniaturasAntigas() {
    const nomes = ['miniaturas.ps1', 'miniaturas-lista.txt', 'miniaturas.json', 'miniaturas.json.tmp'];
    this._limpezaMiniaturas = Promise.all(nomes.map((n) => fs.promises.rm(path.join(this.dataDir, n), { force: true }).catch(() => {})));
    return this._limpezaMiniaturas;
  }

  setCacheSize(gb) {
    this.config.cacheSizeGB = Math.max(1, Math.min(500, Number(gb) || 10));
    this.saveConfig(this.config);
    this._emit();
  }

  /**
   * Opções de cache/envio. Devolve true se a unidade precisa ser remontada para valer.
   * modoEnvio: 'direto' (padrão, nada no disco) | 'cache' (cópia rápida, guarda no disco).
   */
  setOpcoesCache({ modoEnvio, cachePreviasMB, pastaCache, apagarAposEnvio }) {
    let remontar = false;
    if (apagarAposEnvio !== undefined) {
      if ((this.config.apagarAposEnvio !== false) !== !!apagarAposEnvio) remontar = true;
      this.config.apagarAposEnvio = !!apagarAposEnvio;
    }
    if (modoEnvio !== undefined) {
      const m = modoEnvio === 'cache' ? 'cache' : 'direto';
      if ((this.config.modoEnvio === 'cache' ? 'cache' : 'direto') !== m) remontar = true;
      this.config.modoEnvio = m;
    }
    if (pastaCache !== undefined) {
      const nova = pastaCache ? String(pastaCache) : '';
      if ((this.config.pastaCache || '') !== nova) {
        if (nova) fs.mkdirSync(nova, { recursive: true });
        this.config.pastaCache = nova || undefined;
        this.mounter.cacheDir = path.join(this._pastaCache(), 'cache');
        if (this.tg && this.tg.previas) { this.tg.previas.limpar().catch(() => {}); }
        remontar = remontar || this.config.modoEnvio === 'cache';
        this._trocarPrevias = true;
      }
    }
    if (cachePreviasMB !== undefined) {
      this.config.cachePreviasMB = Math.max(0, Math.min(100 * 1024, Math.round(Number(cachePreviasMB) || 0)));
      this._trocarPrevias = true;
    }
    this.saveConfig(this.config);
    if (this._trocarPrevias && this.tg) {
      this._trocarPrevias = false;
      const { Previas } = require('./previas');
      const lim = this._limitePrevias();
      if (lim <= 0) { if (this.tg.previas) this.tg.previas.limpar().catch(() => {}); this.tg.previas = null; }
      else {
        const dir = path.join(this._pastaCache(), 'previas');
        if (!this.tg.previas || this.tg.previas.dir !== dir) this.tg.previas = new Previas(dir, lim * 1024 * 1024);
        else { this.tg.previas.limite = lim * 1024 * 1024; this.tg.previas.pronto.then(() => this.tg.previas.total > this.tg.previas.limite && this.tg.previas._enxugar()).catch(() => {}); }
      }
    }
    this._emit();
    return remontar && !!this.mounter.letter;
  }

  _scheduleBackup() {
    clearTimeout(this._backupTimer);
    if (this._encerrado) { this._backupTimer = null; return; }
    // Files that keep coming for hours used to push the backup away the whole time.
    this._backupDesde = this._backupDesde || Date.now();
    const espera = Math.max(1000, Math.min(BACKUP_MS, this._backupDesde + BACKUP_MAX_MS - Date.now()));
    this._backupTimer = setTimeout(() => { this._backupTimer = null; this.backupNow().catch((e) => this.log('Index backup failed:', e.message)); }, espera);
  }

  backupNow() {
    if (!this.tg || !this.tg.peer || this._backingUp) return Promise.resolve();
    this._backingUp = true;
    this._backupDesde = 0;
    return this._serial(async () => {
      // antes de salvar, junta o que outro computador tenha mudado (para não apagar o trabalho dele)
      try {
        const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
        if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
      } catch (e) { this.log('Could not check the channel index:', e.message); }
      const old = this.config.lastBackupMsgId;
      const json = this.index.toJSON();
      const id = await this.tg.backupIndex(json);
      clearTimeout(this._backupTimer); this._backupTimer = null;
      this.config.lastBackupMsgId = id;
      this.saveConfig(this.config);
      this._gravarBase(json);
      if (old && old !== id) await this.tg.deleteMessages([old]).catch(() => {});
      this.log('Index saved to Telegram (rev', this.index.rev + ').');
    }).finally(() => { this._backingUp = false; });
  }

  async logout() {
    await this.shutdown();
    if (this.tg) { await this.tg.connect().catch(() => {}); await this.tg.logout(); await this.tg.disconnect(); }
    this.config.session = ''; this.config.channel = null; this.config.lastBackupMsgId = null; this.config.chaveCifra = ''; this.config.cifrar = false;
    if (this.tg) this.tg.chave = null;
    this.saveConfig(this.config);
    try { fs.rmSync(path.join(this.dataDir, 'indice.json'), { force: true }); } catch {}
    try { fs.rmSync(this._arqBase(), { force: true }); } catch {}
    try { fs.rmSync(path.join(this.dataDir, 'exclusoes.json'), { force: true }); } catch {}
    this.index._reset();
    this.user = null; this.status = 'desconectado';
    this._emit();
  }

  /**
   * Stops timers, the mount and the local server. Every await is time-boxed so a hung Telegram
   * call (index backup queued behind a long sync, a stalled upload keeping an HTTP connection
   * open) can no longer keep the app from closing. Pending index changes are always saved locally
   * first, so a skipped remote backup is retried on the next start.
   * @param {object} [o]
   * @param {number} [o.backupMs]  how long the final index backup to Telegram may take
   */
  async shutdown({ backupMs = 8000, passoMs = 15000 } = {}) {
    this._pararTimers();
    const passo = (nome, p, ms = passoMs) => comTempo(p, ms).catch((e) => { this.log(`Shutdown: ${nome} ${e.message === 'timed out' ? 'timed out' : 'failed: ' + e.message}`); });
    await passo('unmount', this.mounter.unmount());
    // The index is only loaded after signing in. Before that it is empty and must not replace the file.
    try { if (this.index.carregado) this.index.saveNow(); } catch (e) { this.log('Shutdown: could not save the index:', e.message); }
    if (this.index.rev && this._backupTimer) {
      clearTimeout(this._backupTimer); this._backupTimer = null;
      await passo('index backup', this.backupNow(), backupMs);
    }
    if (this.server) {
      const srv = this.server;
      this.server = null;
      const fechar = srv.close();
      // Drop keep-alive and stalled connections so close() can finish.
      try { if (srv.server && srv.server.closeAllConnections) srv.server.closeAllConnections(); } catch {}
      await passo('local server', fechar, 5000);
    }
    if (this.exclusoes) {
      const fila = this.exclusoes;
      this.exclusoes = null;
      // What does not fit in the time limit is kept on disk and deleted on the next start.
      if (fila.tamanho && this.tg) await passo('pending deletions', fila.esvaziar(), 4000);
      fila.encerrar();
    }
    await passo('index base copy', this._filaBase || Promise.resolve(), 3000);
    if (this.status === 'montado') this.status = 'conectado';
  }

  /**
   * Final shutdown when the app quits: shutdown() plus the Telegram connection, all within
   * `prazoMs`. Resolves even if a step never settles; the caller then force-exits.
   */
  async encerrar({ prazoMs = 20000 } = {}) {
    if (this._encerrando) return this._encerrando;
    this._encerrando = (async () => {
      const fim = Date.now() + prazoMs;
      const resto = () => Math.max(500, fim - Date.now());
      // Stops the reconnect loop, UI pushes and timers from starting new work while we close.
      this._encerrado = true;
      clearTimeout(this._emitT); this._emitT = null;
      if (this._acordar) this._acordar();
      try { await comTempo(this.shutdown({ backupMs: Math.min(8000, prazoMs / 2), passoMs: Math.min(15000, prazoMs / 2) }), resto()); }
      catch { this.log('Shutdown: deadline reached, forcing exit.'); }
      clearTimeout(this._backupTimer); this._backupTimer = null;
      if (this.pastas && this.pastas._timer) { clearTimeout(this.pastas._timer); this.pastas._timer = null; }
      try { this.mounter.killSync(); } catch {}
      if (this.tg) await comTempo(this.tg.disconnect(), Math.min(3000, resto())).catch(() => {});
    })();
    return this._encerrando;
  }
}

module.exports = { Engine, normalizaTelefone };
