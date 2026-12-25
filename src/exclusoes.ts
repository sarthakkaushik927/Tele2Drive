// Deletions on Telegram, in the background. Deleting a folder in the file manager arrives as one
// request per file; each used to wait for its own Telegram call. Now the drive answers at once and
// the messages are deleted up to 100 per call. What is still waiting is kept on disk, so closing
// the app (or losing the connection) does not leave the messages behind.
import fs from 'node:fs';
import path from 'node:path';

type Canal = { type: string; id?: string; hash?: string };
interface Parte { msgId: number; chat?: Canal; dono?: boolean }
interface Opcoes {
  apagar: (ids: number[], canal: Canal | null) => Promise<void>;
  emUso: (parte: Parte) => boolean;
  log?: (...a: unknown[]) => void;
  arquivo?: string | null;
  /** Storage channel the saved list belongs to; a list from another account is discarded. */
  conta?: string;
  esperaMs?: number;
}

const LOTE = 100; // channels.deleteMessages limit

export class FilaExclusao {
  private fila = new Map<string, Set<number>>();
  private timer: NodeJS.Timeout | null = null;
  private salvarTimer: NodeJS.Timeout | null = null;
  private rodando: Promise<void> | null = null;
  private falhas = 0;
  private encerrada = false;
  private readonly esperaMs: number;
  constructor(private readonly o: Opcoes) {
    this.esperaMs = o.esperaMs ?? 400;
    this.carregar();
  }

  get tamanho() { let n = 0; for (const s of this.fila.values()) n += s.size; return n; }

  adicionar(partes: readonly Parte[]) {
    let novas = false;
    for (const p of partes) {
      // Only TeleDrive's own channels: files imported from a chat are never deleted there.
      if (p.chat && !p.dono) continue;
      const k = p.chat ? JSON.stringify(p.chat) : '';
      let ids = this.fila.get(k);
      if (!ids) this.fila.set(k, ids = new Set());
      ids.add(p.msgId);
      novas = true;
    }
    if (!novas) return;
    this.salvar();
    this.agendar(this.esperaMs);
  }

  private agendar(ms: number) {
    if (this.timer || this.rodando || this.encerrada) return;
    this.timer = setTimeout(() => { this.timer = null; void this.rodar(); }, ms);
    this.timer.unref?.();
  }

  private rodar(): Promise<void> {
    if (this.rodando) return this.rodando;
    let espera = 0;
    this.rodando = (async () => {
      try {
        while (this.fila.size && !this.encerrada) {
          const [k, ids] = this.fila.entries().next().value as [string, Set<number>];
          const canal: Canal | null = k ? JSON.parse(k) : null;
          const lote = [...ids].slice(0, LOTE);
          // Checked now, not when queued: a copy or a merge may have started using the message.
          const apagar = lote.filter((msgId) => !this.o.emUso(canal ? { msgId, chat: canal, dono: true } : { msgId }));
          if (apagar.length) await this.o.apagar(apagar, canal);
          for (const id of lote) ids.delete(id);
          if (!ids.size) this.fila.delete(k); else { this.fila.delete(k); this.fila.set(k, ids); } // other channels get a turn
          this.falhas = 0;
        }
      } catch (e) {
        const erro = e as { seconds?: number; errorMessage?: string; message?: string };
        this.falhas++;
        espera = erro.seconds ? erro.seconds * 1000 : Math.min(2000 * 2 ** this.falhas, 5 * 60 * 1000);
        const primeira = this.fila.entries().next().value as [string, Set<number>] | undefined;
        if (primeira && /CHANNEL_INVALID|CHANNEL_PRIVATE|MESSAGE_DELETE_FORBIDDEN|CHAT_ADMIN_REQUIRED/.test(erro.errorMessage ?? '')) {
          this.fila.delete(primeira[0]); // the channel is gone: nothing left to delete there
          espera = 0;
        } else if (primeira) { this.fila.delete(primeira[0]); this.fila.set(primeira[0], primeira[1]); }
        if (this.falhas === 1) this.o.log?.('Could not delete old messages yet, trying again later:', erro.errorMessage || erro.message);
      }
    })().finally(() => {
      this.rodando = null;
      this.salvar();
      if (this.fila.size) this.agendar(espera);
    });
    return this.rodando;
  }

  /** Runs the queue now. Resolves when it is empty or after one failure. */
  async esvaziar() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.rodar();
  }

  /** Stops the timers and writes what is left to disk. */
  encerrar() {
    this.encerrada = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.salvarTimer) clearTimeout(this.salvarTimer);
    this.timer = this.salvarTimer = null;
    this.gravar();
  }

  private salvar() {
    if (!this.o.arquivo || this.salvarTimer || this.encerrada) return;
    this.salvarTimer = setTimeout(() => { this.salvarTimer = null; this.gravar(); }, 1000);
    this.salvarTimer.unref?.();
  }

  private gravar() {
    const arq = this.o.arquivo;
    if (!arq) return;
    try {
      if (!this.fila.size) { fs.rmSync(arq, { force: true }); return; }
      fs.mkdirSync(path.dirname(arq), { recursive: true });
      fs.writeFileSync(arq + '.tmp', JSON.stringify({ conta: this.o.conta ?? '', fila: [...this.fila].map(([k, ids]) => [k, [...ids]]) }));
      fs.renameSync(arq + '.tmp', arq);
    } catch (e) { this.o.log?.('Could not save the pending deletions:', (e as Error).message); }
  }

  private carregar() {
    if (!this.o.arquivo) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.o.arquivo, 'utf8')) as { conta: string; fila: [string, number[]][] };
      if (j.conta !== (this.o.conta ?? '')) return;
      for (const [k, ids] of j.fila) this.fila.set(k, new Set(ids.filter(Number.isInteger)));
      if (this.fila.size) this.agendar(5000);
    } catch { /* no list, or unreadable */ }
  }
}
