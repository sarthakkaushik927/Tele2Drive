// Actions shared by several components (and exported from the bundle for the UI probes).
import { api } from './api';
import { aplicarEstado, chamar, ler, mudar, mudarUi, pedirQrDeNovo, recarregarEstado, recarregarOpcoes, toast } from './store';
import type { Conexoes, Estado } from './api';

/** Renders an engine state right away (synchronously). */
export function render(s: Estado) { aplicarEstado(s, true); }

/** Shows a connection list returned by an action without waiting for the next engine push. */
export function aplicarConexoes(r: Conexoes | true | null) {
  const s = ler().estado;
  if (!s || !r || r === true || !Array.isArray(r.lista)) return;
  mudar({ estado: { ...s, conexoes: { ativa: r.ativa, lista: r.lista } } });
}

/** Opens the connection step from the login screen. A waiting QR code belongs to the old route. */
export function trocarConexao() {
  if (ler().estado?.status === 'aguardando-qr') void api.qrCancelar();
  mudarUi({ escolhendoConexao: true });
}
/** Leaves the connection step: the login continues (and asks for a fresh QR code). */
export async function sairDaConexao() {
  pedirQrDeNovo();
  mudar({ escolhendoConexao: false });
  await recarregarEstado();
}

/**
 * Saves a Telegram app key. On first setup the key is validated with Telegram before saving, so a
 * wrong key shows an error instead of a QR code that never loads. Returns true when saved.
 */
export async function salvarChaveApi(idBruto: string, hashBruto: string, primeiraVez: boolean, mostrarErro?: (e: string) => void): Promise<boolean> {
  const id = idBruto.trim();
  const hash = hashBruto.trim();
  if (!id || !hash) { toast('Fill in both api_id and api_hash.', true); return false; }
  if (!primeiraVez && !confirm('Save this app key? If you are signed in, you will be signed out and will have to scan the QR code again.')) return false;
  if (primeiraVez) {
    const r = await api.validarChaveApi(id, hash);
    if (!r.ok) { mostrarErro?.(r.error); toast(r.error, true); return false; }
  }
  if (!(await chamar('salvarChaveApi', [id, hash], mostrarErro))) return false;
  toast('App key accepted. Scan the QR code to sign in.');
  pedirQrDeNovo();                                   // let the QR code start on the next update
  mudarUi({ editandoChave: false, tela: 'unidade' });  // the drive screen now shows the QR code
  recarregarOpcoes();
  await recarregarEstado();
  return true;
}

// A background check only announces the release. An explicit check also downloads it.
export async function checarAtualizacao(forcar = false, aoFalhar?: (error: string) => void) {
  const resultado = await api.verificarAtualizacao(forcar);
  if (!resultado.ok) {
    if (forcar) {
      mudar({ atualizacao: null });
      aoFalhar?.(resultado.error);
    }
    return;
  }
  const r = resultado.data;
  if (!r) {
    if (forcar) mudar({ atualizacao: null });
    return;
  }
  mudar({
    versaoInstalada: r.atual || '',
    atualizacao: r.disponivel && r.versao ? { versao: r.versao, atual: r.atual || '', pronto: r.pronto } : null,
  }, true);
  return r;
}
