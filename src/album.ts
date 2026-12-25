// Publishes many small files with few Telegram calls. One message per file and one call per message
// is what made thousands of small files slow. Up to 10 documents that become ready close together
// are published in a single messages.sendMultiMedia; each file still gets its own message, so the
// index, the phone view and older TeleDrive versions see no difference.
import { Api } from 'telegram';
import type { TelegramClient } from 'telegram';
import bigInt from 'big-integer';
import { comPrazo } from './prazo';

export interface Item { arquivo: Api.TypeInputFile; nome: string; legenda: string; mime?: string }
export interface Publicada { id: number; msg: Api.Message | null }
interface Pronto extends Item { midia: Api.TypeInputMedia; resolve: (p: Publicada) => void; reject: (e: unknown) => void }
interface Fila { peer: Api.TypeEntityLike; preparando: number; prontos: Pronto[]; enviando: boolean; timer: NodeJS.Timeout | null }

const ALBUM = 10;          // sendMultiMedia limit
const JUNTAR_MS = 60;      // wait this long for neighbours while other files are being prepared
const FLOOD_MAX_S = 15 * 60;
const PRAZO_MS = 2 * 60 * 1000;

const erroRpc = (e: unknown) => (e as { errorMessage?: string }).errorMessage ?? '';

export class Album {
  private filas = new Map<string, Fila>();
  constructor(private readonly cliente: () => TelegramClient, private readonly log: (...a: unknown[]) => void = () => {}) {}

  /**
   * Runs a call, waiting out Telegram's flood limits instead of failing the file. A call without an
   * answer is sent once more: the random ids inside make Telegram ignore the second copy.
   */
  private async chamar<R extends Api.AnyRequest>(pedido: R): Promise<R['__response']> {
    for (let esperado = 0, semResposta = 0; ;) {
      try { return await comPrazo(this.cliente().invoke(pedido), PRAZO_MS); }
      catch (e) {
        if ((e as { code?: string }).code === 'ETIMEDOUT' && !semResposta++) continue;
        const s = Number((e as { seconds?: number }).seconds) || 0;
        if (!s || esperado + s > FLOOD_MAX_S) throw e;
        esperado += s;
        this.log(`Telegram asked to wait ${s}s before the next files. Uploads continue on their own.`);
        await new Promise((r) => setTimeout(r, s * 1000 + 500));
      }
    }
  }

  async publicar(chave: string, peer: Api.TypeEntityLike, item: Item): Promise<Publicada> {
    let f = this.filas.get(chave);
    if (!f) this.filas.set(chave, f = { peer, preparando: 0, prontos: [], enviando: false, timer: null });
    f.preparando++;
    let midia: Api.TypeInputMedia;
    try {
      const r = await this.chamar(new Api.messages.UploadMedia({ peer, media: new Api.InputMediaUploadedDocument({
        file: item.arquivo, mimeType: item.mime || 'application/octet-stream', forceFile: true,
        attributes: [new Api.DocumentAttributeFilename({ fileName: item.nome })],
      }) }));
      const doc = r instanceof Api.MessageMediaDocument ? r.document : null;
      if (!(doc instanceof Api.Document)) throw new Error('Telegram did not return the uploaded document');
      midia = new Api.InputMediaDocument({ id: new Api.InputDocument({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference }) });
    } catch (e) {
      f.preparando--;
      this.bombear(f); // files that were waiting for this one
      throw e;
    }
    const fila = f;
    return new Promise((resolve, reject) => {
      fila.preparando--;
      fila.prontos.push({ ...item, midia, resolve, reject });
      this.bombear(fila);
    });
  }

  private bombear(f: Fila) {
    if (f.enviando || !f.prontos.length) return;
    if (f.prontos.length < ALBUM && f.preparando > 0) { // neighbours are on their way
      f.timer ??= setTimeout(() => { f.timer = null; void this.enviar(f); }, JUNTAR_MS);
      return;
    }
    void this.enviar(f);
  }

  private async enviar(f: Fila) {
    if (f.enviando || !f.prontos.length) return;
    if (f.timer) { clearTimeout(f.timer); f.timer = null; }
    f.enviando = true;
    const lote = f.prontos.splice(0, ALBUM);
    try {
      if (lote.length === 1) await this.umAUm(f, lote);
      else {
        try {
          const ids = lote.map(() => bigInt.randBetween(bigInt(1), bigInt('9223372036854775807')));
          const r = await this.chamar(new Api.messages.SendMultiMedia({ peer: f.peer, silent: true,
            multiMedia: lote.map((x, i) => new Api.InputSingleMedia({ media: x.midia, randomId: ids[i], message: x.legenda.slice(0, 1000), entities: [] })) }));
          const achadas = lerRespostas(r);
          lote.forEach((x, i) => {
            const p = achadas.porRandom.get(ids[i].toString());
            if (p) x.resolve({ id: p, msg: achadas.mensagens.get(p) ?? null });
            else x.reject(new Error('Telegram did not confirm the message of ' + x.nome));
          });
        } catch (e) {
          // Only a refusal by Telegram proves nothing was published. After a network error the album
          // may exist already, so resending could duplicate it: let the drive retry the files.
          if (!erroRpc(e) || erroRpc(e) === 'RANDOM_ID_DUPLICATE' || (e as { seconds?: number }).seconds) throw e;
          this.log('Telegram refused a group of small files, sending them one by one:', erroRpc(e));
          await this.umAUm(f, lote);
        }
      }
    } catch (e) { for (const x of lote) x.reject(e); }
    finally { f.enviando = false; this.bombear(f); }
  }

  private async umAUm(f: Fila, lote: Pronto[]) {
    for (const x of lote) {
      try {
        const randomId = bigInt.randBetween(bigInt(1), bigInt('9223372036854775807'));
        const r = await this.chamar(new Api.messages.SendMedia({ peer: f.peer, media: x.midia, message: x.legenda.slice(0, 1000), randomId, entities: [], silent: true }));
        const a = lerRespostas(r);
        const id = a.porRandom.get(randomId.toString()) ?? [...a.mensagens.keys()][0];
        if (!id) throw new Error('Telegram did not confirm the message of ' + x.nome);
        x.resolve({ id, msg: a.mensagens.get(id) ?? null });
      } catch (e) { x.reject(e); }
    }
  }
}

/** Message ids by random id, and the messages themselves, from the updates Telegram answers with. */
export function lerRespostas(r: unknown): { porRandom: Map<string, number>; mensagens: Map<number, Api.Message> } {
  const porRandom = new Map<string, number>(), mensagens = new Map<number, Api.Message>();
  const updates = r instanceof Api.Updates || r instanceof Api.UpdatesCombined ? r.updates : r instanceof Api.UpdateShort ? [r.update] : [];
  for (const u of updates) {
    if (u instanceof Api.UpdateMessageID) porRandom.set(String(u.randomId), u.id);
    else if ((u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateNewMessage) && u.message instanceof Api.Message) mensagens.set(u.message.id, u.message);
  }
  return { porRandom, mensagens };
}
