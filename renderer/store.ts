// Renderer state: the last engine state plus the few UI-only values (current screen, login tab...).
// Components read slices of it through `useLoja`, so a progress tick only re-renders the parts
// whose slice changed. Engine updates pushed over IPC are coalesced to one commit per animation
// frame and ignored entirely while the window is hidden (closed to the tray): the newest one is
// applied when the window becomes visible again.
import { useRef, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { api, chamar as chamarIpc, type Estado } from './api';

export type Tela = 'unidade' | 'sync' | 'opcoes' | 'registro' | 'atualizacoes';
export type Aba = 'qr' | 'tel';
export type Secao = 'geral' | 'conexao' | 'envios' | 'armazenamento' | 'cifra' | 'conta';
export interface Aviso { msg: string; erro: boolean; visivel: boolean }
export interface Atualizacao { versao: string; atual: string; pronto?: boolean; percent?: number }

export interface Loja {
  estado: Estado | null;
  tela: Tela;
  aba: Aba;
  /** Open section of the Settings screen. */
  secao: Secao;
  /** The user reopened the connection step from the login screen. */
  escolhendoConexao: boolean;
  /** Public build: the user asked to change the key from the login screen. */
  editandoChave: boolean;
  /** A newer build and its download state. */
  atualizacao: Atualizacao | null;
  versaoInstalada: string;
  toast: Aviso;
  /** Bumped to make the Options screen reload its values from the main process. */
  opcoesVersao: number;
}

let atual: Loja = {
  estado: null,
  tela: 'unidade',
  aba: 'qr',
  secao: 'geral',
  escolhendoConexao: false,
  editandoChave: false,
  atualizacao: null,
  versaoInstalada: '',
  toast: { msg: '', erro: false, visivel: false },
  opcoesVersao: 0,
};
const ouvintes = new Set<() => void>();
let qrPedido = false;

export const ler = (): Loja => atual;
function assinar(fn: () => void) { ouvintes.add(fn); return () => { ouvintes.delete(fn); }; }
function avisar() { for (const fn of ouvintes) fn(); }

/**
 * Updates the store. `sincrono` commits the React tree before returning (used by the exported
 * `render`, which the UI probes call and then read the DOM immediately).
 */
export function mudar(patch: Partial<Loja>, sincrono = false) {
  atual = { ...atual, ...patch };
  if (sincrono) flushSync(avisar); else avisar();
}

export const logado = (s: Estado | null) => !!s && (s.status === 'conectado' || s.status === 'montado');

/**
 * The connection step owns the login screen until a connection was chosen (first run), or while
 * the user is changing it. A saved login that is reconnecting is never interrupted on its own.
 */
export const noPassoConexao = (l: Pick<Loja, 'estado' | 'escolhendoConexao'>) => {
  const s = l.estado;
  if (!s || logado(s)) return false;
  if (s.status === 'desconectado' || s.status === 'aguardando-qr') return l.escolhendoConexao || s.conexaoEscolhida === false;
  return l.escolhendoConexao && s.status === 'reconectando';
};

/** Applies an engine state: keeps the screen consistent and starts the QR login on its own. */
export function aplicarEstado(s: Estado, sincrono = false) {
  pendente = null;
  const patch: Partial<Loja> = { estado: s };
  if (!logado(s) && atual.tela !== 'atualizacoes') patch.tela = 'unidade';
  mudar(patch, sincrono);
  efeitos();
}

function efeitos() {
  const { estado: s, aba, editandoChave } = atual;
  if (!s) return;
  if (logado(s)) { qrPedido = false; if (atual.escolhendoConexao) mudar({ escolhendoConexao: false }); return; }
  if (noPassoConexao(atual)) return;   // no login traffic before the connection is chosen
  const formChave = !s.hasApi || editandoChave;
  // QR Code starts by itself, no clicking needed
  if (s.hasApi && !formChave && aba === 'qr' && s.status === 'desconectado' && !qrPedido) { qrPedido = true; void api.qrIniciar(); }
  if (s.status === 'aguardando-qr') qrPedido = true;
}

export function pedirQrDeNovo() { qrPedido = false; }

/** After a login error: hold the automatic QR restart for a few seconds, then try again. */
export function segurarQr() {
  qrPedido = atual.aba === 'qr';
  setTimeout(() => { qrPedido = false; efeitos(); }, 5000);
}

/** Re-evaluates the login side effects after a UI-only change (tab, key form). */
export function mudarUi(patch: Partial<Loja>) { mudar(patch); efeitos(); }

// ---------- IPC state pushes: coalesced and paused while hidden ----------
let pendente: Estado | null = null;
let raf = 0;
let reserva: ReturnType<typeof setTimeout> | undefined;

function aplicarPendente() {
  cancelAnimationFrame(raf); raf = 0;
  clearTimeout(reserva); reserva = undefined;
  if (!pendente || document.hidden) return;
  aplicarEstado(pendente);
}
function agendar() {
  if (raf || reserva !== undefined) return;
  raf = requestAnimationFrame(aplicarPendente);
  // rAF does not run in some occluded windows; never leave a visible window stale.
  reserva = setTimeout(aplicarPendente, 250);
}

/** Receives a state pushed by the main process. Cheap: only the newest one is kept. */
export function receberEstado(s: Estado) {
  pendente = s;
  if (!document.hidden) agendar();
}

export function iniciarVisibilidade() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0; clearTimeout(reserva); reserva = undefined; }
    else if (pendente) agendar();
  });
}

// ---------- toast ----------
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string, erro = false) {
  mudar({ toast: { msg, erro, visivel: true } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => mudar({ toast: { ...atual.toast, visivel: false } }), erro ? 7000 : 3500);
}

/** IPC call that reports failures in the toast (and optionally somewhere else too). */
export const chamar: typeof chamarIpc = (canal, args, aoFalhar) =>
  chamarIpc(canal, args, (e) => { toast(e, true); aoFalhar?.(e); });

export const recarregarEstado = () => chamar('estado', []).then((x) => { if (x && x !== true) aplicarEstado(x, true); });
export const recarregarOpcoes = () => mudar({ opcoesVersao: atual.opcoesVersao + 1 });

// ---------- hook ----------
export function iguaisRaso(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
export const iguaisJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Subscribes to a slice of the store. The component re-renders only when `igual` says the slice
 * changed (shallow comparison by default), not on every engine tick.
 */
export function useLoja<T>(sel: (l: Loja) => T, igual: (a: T, b: T) => boolean = iguaisRaso): T {
  // Cached per (snapshot, selector): selectors may close over props, so a new render re-selects.
  const memo = useRef<{ loja: Loja; sel: (l: Loja) => T; valor: T } | null>(null);
  const snapshot = () => {
    const m = memo.current;
    if (m && m.loja === atual && m.sel === sel) return m.valor;
    const valor = sel(atual);
    if (m && igual(m.valor, valor)) { m.loja = atual; m.sel = sel; return m.valor; }
    memo.current = { loja: atual, sel, valor };
    return valor;
  };
  return useSyncExternalStore(assinar, snapshot);
}
