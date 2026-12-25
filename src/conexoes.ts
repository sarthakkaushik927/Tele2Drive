// Saved ways to reach Telegram: the direct connection plus any number of proxies. The user can test
// them side by side and then pick one. Secrets stay in this process: `lista()` never has them.
import crypto from 'node:crypto';
import { describeProxy, normalizeProxy, parseProxyLink, type ProxySettings } from './proxy';

export type Conexao = ProxySettings & { id: string };
export interface Teste { estado: 'testando' | 'ok' | 'falhou'; ms?: number; erro?: string; em: number }
export type Testar = (proxy: ProxySettings | null) => Promise<number>;

export const DIRETA = 'direta';
const LIMITE = 100;
const JUNTAS = 5; // tests running at the same time

const credencial = (c: ProxySettings) => (c.type === 'mtproto' ? c.secret : `${c.username ?? ''}\0${c.password ?? ''}`);
const iguais = (a: ProxySettings, b: ProxySettings) =>
  a.type === b.type && a.host.toLowerCase() === b.host.toLowerCase() && Number(a.port) === Number(b.port) && credencial(a) === credencial(b);

function validar(cfg: unknown): ProxySettings {
  const g = normalizeProxy(cfg);
  if (!g) throw Object.assign(new Error('Pick a proxy type.'), { code: 'EPROXY' });
  if (g.MTProxy) return { type: 'mtproto', host: g.ip, port: g.port, secret: g.secret };
  return { type: 'socks5', host: g.ip, port: g.port, ...(g.username ? { username: g.username, password: g.password } : {}) };
}

/** tg:// and t.me links, plus socks5://user:pass@host:port as proxy lists write it. */
function lerLinha(linha: string): ProxySettings {
  if (!/^socks5h?:\/\//i.test(linha)) return validar(parseProxyLink(linha));
  let u: URL;
  try { u = new URL(linha); } catch { throw new Error('Not a valid SOCKS5 address.'); }
  return validar({ type: 'socks5', host: u.hostname, port: u.port || 1080, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) });
}
/** What may be shown about a refused line: no secret, no password. */
const semSegredo = (linha: string) => linha.replace(/((?:secret|pass)=)[^&\s]*/gi, '$1…').replace(/\/\/[^/@\s]*@/, '//…@').slice(0, 80);

export class Conexoes {
  private itens: Conexao[] = [];
  private testes = new Map<string, Teste>();
  private rodando = new Map<string, Promise<void>>();

  /** @param salvo what `serializar()` returned; unreadable data starts an empty list */
  constructor(salvo: unknown, private readonly aoMudar: () => void = () => {}) {
    let lista: unknown = [];
    try { lista = JSON.parse(String(salvo || '[]')); } catch { /* damaged: start over */ }
    for (const x of Array.isArray(lista) ? lista : []) {
      try { this.itens.push({ ...validar(x), id: String((x as Conexao).id || novoId()) }); } catch { /* skip one bad entry */ }
    }
  }

  serializar() { return this.itens.length ? JSON.stringify(this.itens) : ''; }

  obter(id: string): Conexao | null {
    if (id === DIRETA) return null;
    const c = this.itens.find((x) => x.id === id);
    if (!c) throw new Error('That connection is no longer in the list.');
    return c;
  }

  /** Id of the entry with these settings; adds it when missing (a proxy saved by an older version). */
  garantir(proxy: unknown): string {
    if (!proxy) return DIRETA;
    let cfg: ProxySettings;
    try { cfg = validar(proxy); } catch { return DIRETA; }
    const existente = this.itens.find((x) => iguais(x, cfg));
    if (existente) return existente.id;
    const id = novoId();
    this.itens.push({ ...cfg, id });
    return id;
  }

  adicionar(entrada: unknown): { adicionadas: number; ignoradas: { linha: string; erro: string }[] } {
    if (typeof entrada !== 'string') { // typed by hand: the error belongs to the form
      const cfg = validar(entrada);
      if (this.itens.some((x) => iguais(x, cfg))) throw new Error('This connection is already in the list.');
      this.incluir(cfg);
      return { adicionadas: 1, ignoradas: [] };
    }
    let adicionadas = 0;
    const ignoradas: { linha: string; erro: string }[] = [];
    for (const linha of entrada.split(/\s+/).filter(Boolean)) {
      try {
        const cfg = lerLinha(linha);
        if (this.itens.some((x) => iguais(x, cfg))) throw new Error('Already in the list.');
        this.incluir(cfg);
        adicionadas++;
      } catch (e) { ignoradas.push({ linha: semSegredo(linha), erro: (e as Error).message }); }
    }
    return { adicionadas, ignoradas };
  }

  private incluir(cfg: ProxySettings) {
    if (this.itens.length >= LIMITE) throw new Error(`The list is full (${LIMITE}). Remove some connections first.`);
    this.itens.push({ ...cfg, id: novoId() });
  }

  remover(id: string) {
    this.obter(id);
    this.itens = this.itens.filter((x) => x.id !== id);
    this.testes.delete(id);
  }

  /** Tests the given connections (all of them by default), a few at a time. */
  async testar(testar: Testar, ids?: readonly string[]) {
    const todos = [DIRETA, ...this.itens.map((x) => x.id)];
    const fila = (ids?.length ? ids : todos).filter((id) => todos.includes(id));
    for (const id of fila) if (!this.rodando.has(id)) this.testes.set(id, { estado: 'testando', em: Date.now() });
    this.aoMudar();
    const trabalhador = async () => { for (let id = fila.shift(); id !== undefined; id = fila.shift()) await this.testarUma(testar, id); };
    await Promise.all(Array.from({ length: JUNTAS }, trabalhador));
  }

  private testarUma(testar: Testar, id: string): Promise<void> {
    const existente = this.rodando.get(id);
    if (existente) return existente;
    const p = (async () => {
      let r: Teste;
      try { r = { estado: 'ok', ms: Math.round(await testar(this.obter(id))), em: Date.now() }; }
      catch (e) { r = { estado: 'falhou', erro: (e as Error).message, em: Date.now() }; }
      if (id === DIRETA || this.itens.some((x) => x.id === id)) this.testes.set(id, r);
    })().finally(() => { this.rodando.delete(id); this.aoMudar(); });
    this.rodando.set(id, p);
    return p;
  }

  /** Renderer-safe list; the direct connection always comes first. */
  lista(ativa: string) {
    const teste = (id: string) => this.testes.get(id) ?? null;
    return [
      { id: DIRETA, type: 'none' as const, descricao: 'Direct connection', ativa: ativa === DIRETA, teste: teste(DIRETA) },
      ...this.itens.map((c) => ({
        id: c.id, type: c.type, host: c.host, port: c.port, username: c.type === 'socks5' ? c.username ?? '' : '',
        temSegredo: c.type === 'mtproto' || !!c.password, descricao: describeProxy(c), ativa: ativa === c.id, teste: teste(c.id),
      })),
    ];
  }
}

const novoId = () => crypto.randomBytes(6).toString('hex');
