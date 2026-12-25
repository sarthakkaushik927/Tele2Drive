// Smart download routes, the idea behind Xbox's Smart Download Client: a data centre can be reached
// through several addresses (regular, static and media-only). When a download starts, its first
// chunks are spread over them and timed; the rest goes through the fastest one. Other addresses
// are timed again now and then, so a route that slows down is replaced while a file downloads.
// Only real chunks are timed: measuring never downloads anything extra.

export interface Endereco { ip: string; port: number; media: boolean }
interface OpcaoDc { id: number; ipAddress: string; port: number; ipv6?: boolean; mediaOnly?: boolean; cdn?: boolean; tcpoOnly?: boolean; secret?: unknown }
interface Rota extends Endereco { chave: string; velocidade: number; amostras: number; medidaEm: number; bloqueadaAte: number; falhas: number }

const AMOSTRAS = 2;                    // timed chunks before an address can be judged
const REMEDIR_MS = 2 * 60 * 1000;      // time a slower address again after this long
const BLOQUEIO_MS = 60 * 1000;         // first pause after a failure (doubles, up to 15 min)
const MELHORA = 1.2;                   // switch only for a clear gain, so routes do not flap

/** Addresses usable by a plain TCP client. Media-only ones come first: they are not speed-capped. */
export function enderecosDoDc(opcoes: readonly OpcaoDc[], dcId: number, ipv6 = false): Endereco[] {
  const vistos = new Set<string>();
  return opcoes
    .filter((o) => o.id === dcId && !!o.ipv6 === ipv6 && !o.cdn && !o.tcpoOnly && !o.secret)
    .map((o) => ({ ip: o.ipAddress, port: o.port, media: !!o.mediaOnly }))
    .filter((e) => { const k = `${e.ip}:${e.port}`; if (vistos.has(k)) return false; vistos.add(k); return true; })
    .sort((a, b) => Number(b.media) - Number(a.media));
}

export class Rotas {
  private rotas: Rota[];
  private atual: Rota | null = null;
  constructor(enderecos: readonly Endereco[], private readonly aoTrocar: (rota: Endereco, velocidade: number) => void = () => {}, private readonly agora: () => number = Date.now) {
    this.rotas = enderecos.map((e) => ({ ...e, chave: `${e.ip}:${e.port}`, velocidade: 0, amostras: 0, medidaEm: 0, bloqueadaAte: 0, falhas: 0 }));
  }

  private livres() { const t = this.agora(); return this.rotas.filter((r) => r.bloqueadaAte <= t); }

  /**
   * Address for the next chunk. `emTeste` counts the chunks already being timed per address, so
   * parallel requests spread over the untested ones. Null when every address is paused.
   */
  escolher(emTeste: ReadonlyMap<string, number> = new Map()): (Endereco & { chave: string }) | null {
    const livres = this.livres();
    if (!livres.length) return null;
    const novas = livres.filter((r) => r.amostras + (emTeste.get(r.chave) ?? 0) < AMOSTRAS);
    if (novas.length) return novas.reduce((a, b) => (a.amostras + (emTeste.get(a.chave) ?? 0) <= b.amostras + (emTeste.get(b.chave) ?? 0) ? a : b));
    const melhor = this.melhor(livres);
    const velha = livres.find((r) => r !== melhor && this.agora() - r.medidaEm > REMEDIR_MS && !emTeste.get(r.chave));
    return velha ?? melhor;
  }

  private melhor(livres: Rota[]): Rota {
    const topo = livres.reduce((a, b) => (b.velocidade > a.velocidade ? b : a));
    if (this.atual && livres.includes(this.atual) && topo.velocidade < this.atual.velocidade * MELHORA) return this.atual;
    if (topo !== this.atual) { this.atual = topo; if (topo.amostras) this.aoTrocar(topo, topo.velocidade); }
    return topo;
  }

  /** A chunk of `bytes` arrived in `ms`. Short reads say more about latency than speed: ignored. */
  registrar(chave: string, bytes: number, ms: number) {
    const r = this.rotas.find((x) => x.chave === chave);
    if (!r) return;
    r.falhas = 0;
    if (bytes < 256 * 1024) return;
    const v = bytes / Math.max(ms, 1);
    r.velocidade = r.amostras ? r.velocidade * 0.7 + v * 0.3 : v;
    r.amostras++;
    r.medidaEm = this.agora();
  }

  falhou(chave: string) {
    const r = this.rotas.find((x) => x.chave === chave);
    if (!r) return;
    r.bloqueadaAte = this.agora() + Math.min(BLOQUEIO_MS * 2 ** r.falhas, 15 * 60 * 1000);
    r.falhas++;
    r.amostras = 0;
    if (this.atual === r) this.atual = null;
  }

  get total() { return this.rotas.length; }
}
