// Download connections. Each data centre gets a small pool over the addresses that src/rotas.ts
// compares. One request at a time per connection: Telegram closes media-only connections that
// carry more. When no address works the caller falls back to GramJS' own connection.
import { Api } from 'telegram';
import { comPrazo } from './prazo';
import { enderecosDoDc, Rotas, type Endereco } from './rotas';

interface Sender {
  connect(conexao: unknown, forcar: boolean): Promise<boolean>;
  send(pedido: unknown): Promise<unknown>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  reconnect(): void;
  _retries: number;
  _isMainSender: boolean;
  _onConnectionBreak: () => void;
}
/** The GramJS internals used here; the upload pool in telegram.js relies on the same ones. */
interface Cliente {
  session: { dcId: number };
  _connection: new (o: object) => unknown;
  _createExportedSender(dcId: number): Sender;
  getSender(dcId: number): Promise<unknown>;
  invoke(pedido: unknown): Promise<unknown>;
  _log: unknown; _proxy?: { MTProxy?: boolean }; testServers?: boolean; networkSocket?: unknown;
}
interface Conexao { chave: string; sender: Sender | null; ocupada: boolean; quebrada: boolean; quebra: Promise<never>; quebrar: (e: Error) => void }
interface Dc { rotas: Rotas; conexoes: Conexao[] }

const ABRIR_MS = 10 * 1000;
const OCIOSO_MS = 60 * 1000;
const TENTAR_DE_NOVO_MS = 60 * 1000;
const MAX_CONEXOES = 10;
const TENTATIVAS = 3;

/** Answers about the file or the account: the address did its job, the caller must handle them. */
const doPedido = (e: { errorMessage?: string; seconds?: number; newDc?: number }) =>
  !!e.seconds || !!e.newDc || /^(FILE_|FLOOD|LOCATION_|OFFSET_|LIMIT_)/.test(e.errorMessage ?? '');

export class Baixador {
  private dcs = new Map<number, Promise<Dc | null>>();
  private ocioso: NodeJS.Timeout | null = null;
  constructor(private readonly cliente: () => unknown, private readonly log: (...a: unknown[]) => void = () => {}) {}

  /** Runs one GetFile over the best address. Null: no address available, use the normal connection. */
  async baixar(dcId: number, pedido: Api.upload.GetFile, prazoMs: number): Promise<Buffer | null> {
    const dc = await this.dc(dcId);
    if (!dc) return null;
    for (let t = 0; t < TENTATIVAS; t++) {
      const emUso = new Map<string, number>();
      for (const c of dc.conexoes) if (c.ocupada) emUso.set(c.chave, (emUso.get(c.chave) ?? 0) + 1);
      const rota = dc.rotas.escolher(emUso);
      if (!rota) return null;
      let c = dc.conexoes.find((x) => x.chave === rota.chave && !x.ocupada && !x.quebrada && x.sender?.isConnected());
      const nova = !c;
      if (!c) { this.abrirEspaco(dc); dc.conexoes.push(c = criarConexao(rota.chave)); }
      c.ocupada = true;
      try {
        if (nova) await comPrazo(this.conectar(c, dcId, rota), ABRIR_MS);
        const inicio = performance.now();
        const r = await comPrazo(Promise.race([c.sender!.send(pedido), c.quebra]), prazoMs) as Api.upload.File;
        const bytes = Buffer.isBuffer(r.bytes) ? r.bytes : Buffer.from(r.bytes);
        dc.rotas.registrar(rota.chave, bytes.length, performance.now() - inicio);
        return bytes;
      } catch (e) {
        if (doPedido(e as { errorMessage?: string })) throw e;
        // An idle connection that Telegram closed says nothing about the address: just reopen it.
        if (nova || !c.quebrada) dc.rotas.falhou(rota.chave);
        this.descartar(dc, c);
      } finally { c.ocupada = false; this.tocar(); }
    }
    return null;
  }

  private dc(dcId: number): Promise<Dc | null> {
    let p = this.dcs.get(dcId);
    if (!p) {
      p = this.preparar(dcId).catch(() => null);
      this.dcs.set(dcId, p);
      const atual = p;
      void p.then((dc) => { if (!dc) setTimeout(() => { if (this.dcs.get(dcId) === atual) this.dcs.delete(dcId); }, TENTAR_DE_NOVO_MS).unref?.(); });
    }
    return p;
  }

  private async preparar(dcId: number): Promise<Dc | null> {
    const c = this.cliente() as Cliente;
    if (typeof c._createExportedSender !== 'function' || typeof c._connection !== 'function' || Object.hasOwn(c, 'getSender')) return null;
    if (c._proxy?.MTProxy) return null; // the proxy picks the address itself
    const cfg = await comPrazo(c.invoke(new Api.help.GetConfig()), ABRIR_MS) as Api.Config;
    const enderecos = enderecosDoDc(cfg.dcOptions, dcId);
    if (!enderecos.length) return null;
    // Files in another data centre: GramJS authorises our key there once, the pool reuses it.
    if (dcId !== c.session.dcId) await comPrazo(c.getSender(dcId), 30 * 1000);
    const rotas = new Rotas(enderecos, (r, v) => this.log(`Fastest download route: ${r.media ? 'Telegram media server' : 'Telegram server'} ${r.ip} (${(v * 1000 / 1048576).toFixed(1)} MB/s per connection).`));
    return { rotas, conexoes: [] };
  }

  private async conectar(c: Conexao, dcId: number, rota: Endereco) {
    const cliente = this.cliente() as Cliente;
    const s = cliente._createExportedSender(dcId);
    c.sender = s;
    // Fail fast instead of GramJS' endless reconnects, and never touch the main connection.
    s._retries = 1;
    s._isMainSender = false;
    const quebrou = () => { c.quebrada = true; c.quebrar(new Error('Download connection closed')); };
    s._onConnectionBreak = quebrou;
    s.reconnect = quebrou;
    const ok = await s.connect(new cliente._connection({
      ip: rota.ip, port: rota.port, dcId, loggers: cliente._log, proxy: cliente._proxy, testServers: cliente.testServers, socket: cliente.networkSocket,
    }), false);
    if (!ok) throw new Error('Could not open a download connection');
  }

  private abrirEspaco(dc: Dc) {
    if (dc.conexoes.length < MAX_CONEXOES) return;
    const livre = dc.conexoes.find((c) => !c.ocupada);
    if (livre) this.descartar(dc, livre);
  }

  private descartar(dc: Dc, c: Conexao) {
    const i = dc.conexoes.indexOf(c);
    if (i >= 0) dc.conexoes.splice(i, 1);
    c.quebrada = true;
    void Promise.resolve().then(() => c.sender?.disconnect()).catch(() => {});
  }

  private tocar() {
    if (this.ocioso) clearTimeout(this.ocioso);
    this.ocioso = setTimeout(() => void this.fecharOciosas(), OCIOSO_MS);
    this.ocioso.unref?.();
  }

  private async fecharOciosas() {
    for (const p of this.dcs.values()) {
      const dc = await p;
      if (dc) for (const c of dc.conexoes.filter((x) => !x.ocupada)) this.descartar(dc, c);
    }
  }

  fechar() {
    if (this.ocioso) { clearTimeout(this.ocioso); this.ocioso = null; }
    for (const p of this.dcs.values()) void p.then((dc) => { if (dc) for (const c of [...dc.conexoes]) { c.quebrar(new Error('Disconnected')); this.descartar(dc, c); } });
    this.dcs.clear();
  }
}

function criarConexao(chave: string): Conexao {
  let quebrar: (e: Error) => void = () => {};
  const quebra = new Promise<never>((_, reject) => { quebrar = reject; });
  quebra.catch(() => {});
  return { chave, sender: null, ocupada: false, quebrada: false, quebra, quebrar };
}
