// Pause, resume and cancel for the transfers that run through the local server, plus their speed and
// the list of recent uploads. Pauses belong to the file, not to one request: when rclone gives up on
// a paused request and sends the file again, the new request has to stay paused too.

export type TipoTransferencia = 'enviando' | 'baixando';
export type EstadoTransferencia = 'ativa' | 'pausada' | 'fila' | 'cancelando';
export type ResultadoEnvio = 'feito' | 'cancelada' | 'interrompida';

export interface Transferencia {
  id: string; type: TipoTransferencia; name: string; path: string; done: number; total: number; started: number;
  /** Waiting for one of the slots for large files. */
  fila: boolean;
  /** The user asked to cancel it. */
  cancelando: boolean;
  /** Replaced by another request or its file is gone: not worth a line in the recent list. */
  descartada: boolean;
  parar: AbortController;
  amostras: { em: number; done: number }[];
}
/** What the window gets: plain data only, it crosses the IPC boundary. */
export interface VistaTransferencia {
  id: string; type: TipoTransferencia; name: string; path: string; done: number; total: number; estado: EstadoTransferencia; velocidade: number;
}
export interface EnvioRecente { id: string; name: string; path: string; bytes: number; estado: ResultadoEnvio; em: number }

const MAX_RECENTES = 30;
const JANELA_MS = 6000;                  // speed is the average of the last seconds
const AMOSTRA_MS = 500;
const GUARDAR_PAUSA_MS = 10 * 60 * 1000; // longer than rclone waits before it sends a file again
const RECUSAR_LEITURA_MS = 15 * 1000;    // a cancelled download is refused, or rclone just reopens it

const chaveDe = (t: Pick<Transferencia, 'type' | 'path'>) => `${t.type}:${t.path}`;

export class ControleTransferencias {
  /** "Pause all": also holds uploads that start later. */
  todas = false;
  private pausadas = new Set<string>();
  private liberadas = new Set<string>();  // resumed one by one while everything else stays paused
  private vencimentos = new Map<string, NodeJS.Timeout>();
  private esperando = new Set<() => void>();
  private recusadas = new Map<string, number>();
  private recentes: EnvioRecente[] = [];

  criar(id: string, type: TipoTransferencia, name: string, path: string, total: number): Transferencia {
    const t: Transferencia = { id, type, name, path, done: 0, total, started: Date.now(), fila: false, cancelando: false, descartada: false, parar: new AbortController(), amostras: [] };
    const venc = this.vencimentos.get(chaveDe(t));
    if (venc) { clearTimeout(venc); this.vencimentos.delete(chaveDe(t)); }
    return t;
  }

  pausada(t: Transferencia): boolean {
    const k = chaveDe(t);
    return this.pausadas.has(k) || (this.todas && t.type === 'enviando' && !this.liberadas.has(k));
  }

  /** Waits while `t` is paused. False when it was cancelled or its connection closed. */
  async passar(t: Transferencia): Promise<boolean> {
    const sinal = t.parar.signal;
    while (!sinal.aborted && this.pausada(t)) {
      t.amostras = [];
      await new Promise<void>((resolve) => {
        const acordar = () => { this.esperando.delete(acordar); sinal.removeEventListener('abort', acordar); resolve(); };
        this.esperando.add(acordar);
        sinal.addEventListener('abort', acordar, { once: true });
      });
    }
    return !sinal.aborted;
  }

  pausar(t: Transferencia) { this.liberadas.delete(chaveDe(t)); this.pausadas.add(chaveDe(t)); t.amostras = []; }

  continuar(t: Transferencia) {
    this.pausadas.delete(chaveDe(t));
    if (this.todas) this.liberadas.add(chaveDe(t));
    this.acordar();
  }

  /** Holds every upload, now and later, and the given downloads. Other reads (icons, folders) go on. */
  pausarTudo(downloads: Iterable<Transferencia>) {
    this.todas = true;
    this.liberadas.clear();
    for (const t of downloads) this.pausar(t);
  }

  continuarTudo() {
    this.todas = false;
    this.pausadas.clear(); this.liberadas.clear();
    for (const venc of this.vencimentos.values()) clearTimeout(venc);
    this.vencimentos.clear();
    this.acordar();
  }

  /** Stops the request. A cancelled download is refused for a while so that the copy ends. */
  cancelar(t: Transferencia) {
    t.cancelando = true;
    this.esquecer(chaveDe(t));
    if (t.type === 'baixando') this.recusadas.set(t.path, Date.now() + RECUSAR_LEITURA_MS);
    t.parar.abort();
  }

  /** Stops a request whose file changed or is gone, without showing it as a failure. */
  descartar(t: Transferencia) { t.descartada = true; t.parar.abort(); }

  leituraRecusada(path: string): boolean {
    const ate = this.recusadas.get(path);
    if (ate === undefined) return false;
    if (Date.now() < ate) return true;
    this.recusadas.delete(path);
    return false;
  }

  /** Call for every request that ended. `ultima`: no other request of the same file is running. */
  terminar(t: Transferencia, ok: boolean, ultima: boolean) {
    const k = chaveDe(t);
    if (ultima) {
      if (ok || t.cancelando || t.type === 'baixando') this.esquecer(k);
      else if (this.pausadas.has(k)) {
        const venc = setTimeout(() => this.esquecer(k), GUARDAR_PAUSA_MS);
        venc.unref();
        this.vencimentos.set(k, venc);
      }
    }
    if (t.type !== 'enviando' || t.descartada) return;
    const estado: ResultadoEnvio = ok ? 'feito' : t.cancelando ? 'cancelada' : 'interrompida';
    // One line per file: a retry that worked replaces the interrupted attempt.
    this.recentes = [{ id: t.id, name: t.name, path: t.path, bytes: ok ? t.done : t.total, estado, em: Date.now() }, ...this.recentes.filter((r) => r.path !== t.path)].slice(0, MAX_RECENTES);
  }

  progresso(t: Transferencia) {
    const agora = Date.now(), ultima = t.amostras.at(-1);
    if (ultima && agora - ultima.em < AMOSTRA_MS) return;
    t.amostras.push({ em: agora, done: t.done });
    while (t.amostras.length > 2 && agora - t.amostras[1].em > JANELA_MS) t.amostras.shift();
  }

  ver(t: Transferencia): VistaTransferencia {
    const estado: EstadoTransferencia = t.cancelando ? 'cancelando' : this.pausada(t) ? 'pausada' : t.fila ? 'fila' : 'ativa';
    const inicio = t.amostras[0], ms = inicio ? Date.now() - inicio.em : 0;
    const velocidade = estado === 'ativa' && ms >= AMOSTRA_MS ? Math.max(0, Math.round((t.done - inicio.done) * 1000 / ms)) : 0;
    return { id: t.id, type: t.type, name: t.name, path: t.path, done: t.done, total: t.total, estado, velocidade };
  }

  resumo() { return { todas: this.todas, recentes: this.recentes }; }
  limparRecentes() { this.recentes = []; }

  private esquecer(k: string) {
    this.pausadas.delete(k); this.liberadas.delete(k);
    clearTimeout(this.vencimentos.get(k)); this.vencimentos.delete(k);
  }
  private acordar() { for (const fn of [...this.esperando]) fn(); }
}
