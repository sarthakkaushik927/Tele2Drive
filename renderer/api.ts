// Typed view of the preload bridge (preload.js). The bridge itself is the security boundary and
// must not change; this file only describes it so the React components get type checking.

export type Resposta<T = unknown> = { ok: true; data?: T } | { ok: false; error: string };

export interface Usuario { name?: string; phone?: string }
export interface Montagem { letter: string; mode: 'rclone' | string; path?: string }
export interface Atividade {
  id: string; type: 'enviando' | 'baixando' | string; name: string; path: string; done: number; total?: number;
  estado: 'ativa' | 'pausada' | 'fila' | 'cancelando';
  /** Bytes per second over the last seconds; 0 while unknown. */
  velocidade: number;
}
export interface EnvioRecente { id: string; name: string; path: string; bytes: number; estado: 'feito' | 'cancelada' | 'interrompida'; em: number }
export interface Transferencias { todas: boolean; recentes: EnvioRecente[] }
export interface Pasta { chave: string; path: string; title?: string; arquivos: number; off?: boolean; apagado?: boolean }
export interface SyncInfo {
  rodando?: boolean;
  progresso?: { conversa: string; vistos: number; novos: number } | null;
  ultimo?: number | null;
  marcadas?: number;
  auto?: boolean;
  modo?: 'intervalo' | 'horario';
  intervaloMin?: number;
  horario?: string;
  proxima?: number | null;
  pastas?: Pasta[];
}
export interface CifraInfo { ligado: boolean; existe: boolean; desbloqueada: boolean; precisaSenha: boolean }
export interface ChaveInfo { source: 'user' | 'builtin' | 'none'; apiId?: number | string }
export interface PreviasInfo { bytes: number; limite: number; arquivos: number }

export type TipoProxy = 'none' | 'socks5' | 'mtproto';
/** Renderer-safe proxy settings: the stored secret/password is never sent, only `temSegredo`. */
export interface ProxyInfo { type: TipoProxy; host?: string; port?: number | string; username?: string; temSegredo?: boolean; descricao?: string }
/** Proxy settings to test or save. An empty password/secret with an unchanged type keeps the stored one. */
export interface ProxyCfg { type: TipoProxy; host?: string; port?: number | string; username?: string; password?: string; secret?: string }

/** One selectable route to Telegram. 'direta' is always first; secrets never reach the renderer. */
export interface TesteConexao { estado: 'testando' | 'ok' | 'falhou'; ms?: number; erro?: string; em: number }
export interface ConexaoInfo {
  id: string; type: TipoProxy; host?: string; port?: number | string; username?: string;
  temSegredo?: boolean; descricao: string; ativa: boolean; teste: TesteConexao | null;
}
export interface Conexoes { ativa: string; escolhida: boolean; lista: ConexaoInfo[] }
export interface ConexoesAdicionadas extends Conexoes { adicionadas: number; ignoradas: { linha: string; erro: string }[] }

export interface UsoCategoria { bytes: number; arquivos: number }
export interface UsoCache {
  upload: UsoCategoria & { pendentes: number; pendentesBytes: number };
  previas: UsoCategoria; temporarios: UsoCategoria; atualizacoes: UsoCategoria; total: number;
}
export type CategoriaCache = 'upload' | 'previas' | 'temporarios' | 'atualizacoes';
export interface CacheLimpo { liberados: number; pendentes: number; uso: UsoCache; atualizacaoEmUso?: boolean }

export interface Estado {
  status: string;
  semRede?: boolean;
  user: Usuario | null;
  hasApi: boolean;
  apiKey: ChaveInfo | null;
  variante?: 'public' | 'personal' | string;
  versao?: string;
  qr: { dataUrl: string } | null;
  channel: { title: string } | null;
  mounted?: Montagem | null;
  platform?: string;
  letter: string;
  pastaCache?: string;
  cachePreviasMB?: number;
  cifra: CifraInfo | null;
  freeLetters: string[];
  winfsp: boolean;
  stats: { bytes: number; files: number; dirs: number };
  activity: Atividade[];
  transferencias?: Transferencias;
  log: string[];
  sync?: SyncInfo | null;
  previas: PreviasInfo | null;
  /** Safe description of the Telegram connection (a string, or the ProxyInfo with `descricao`). */
  proxy?: string | ProxyInfo | null;
  /** False until the user picked a connection (first run): the login waits for it. */
  conexaoEscolhida?: boolean;
  conexoes?: Pick<Conexoes, 'ativa' | 'lista'> | null;
}

export interface Opcoes {
  autoMount: boolean;
  autoStart: boolean;
  platform?: string;
  cacheSizeGB: number;
  volumeLabel?: string;
  modoEnvio: 'direto' | 'cache';
  cachePreviasMB: number;
  pastaCache: string;
  apagarAposEnvio?: boolean;
}
/** Every Settings section saves only its own fields. */
export type OpcoesSalvar = Partial<Omit<Opcoes, 'platform'>>;

export interface Conversa {
  key: string;
  title: string;
  kind: 'salvas' | 'canal' | 'grupo' | string;
  ref: unknown;
  on: boolean;
  criador?: boolean;
  jaSincronizada?: boolean;
}
export interface SalvarSync {
  conversas: Pick<Conversa, 'key' | 'title' | 'kind' | 'ref' | 'on'>[];
  auto?: boolean;
  modo?: string;
  intervaloMin?: number;
  horario?: string;
}
export interface ProgressoAtualizacao { atual: string; versao: string; percent: number }
export interface InfoAtualizacao { disponivel?: boolean; atual?: string; versao?: string; url?: string; pronto?: boolean }

type Chamada<A extends unknown[] = [], T = unknown> = (...args: A) => Promise<Resposta<T>>;

export interface PreloadApi {
  estado: Chamada<[], Estado>;
  enviarCodigo: Chamada<[phone: string], { viaApp?: boolean }>;
  entrar: Chamada<[code: string], { needPassword?: boolean }>;
  senha: Chamada<[pw: string]>;
  qrIniciar: Chamada;
  qrCancelar: Chamada;
  pararReconexao: Chamada;
  limparPrevias: Chamada;
  aoErro: (fn: (msg: string) => void) => void;
  montar: Chamada<[letter: string]>;
  desmontar: Chamada;
  instalarWinfsp: Chamada;
  abrirUnidade: Chamada;
  pausarTransferencia: Chamada<[id: string]>;
  continuarTransferencia: Chamada<[id: string]>;
  cancelarTransferencia: Chamada<[id: string]>;
  pausarTudo: Chamada;
  continuarTudo: Chamada;
  limparRecentes: Chamada;
  letras: Chamada<[], string[]>;
  backup: Chamada;
  conversas: Chamada<[], Conversa[]>;
  salvarSync: Chamada<[o: SalvarSync]>;
  sincronizar: Chamada;
  buscarMudancas: Chamada<[], unknown>;
  reativarPasta: Chamada<[chave: string]>;
  esquecerPasta: Chamada<[chave: string]>;
  sair: Chamada;
  abrirDados: Chamada;
  opcoes: Chamada<[], Opcoes>;
  salvarOpcoes: Chamada<[o: OpcoesSalvar], { remontar?: 'feito' | 'depois' } | true>;
  escolherPastaCache: Chamada<[], string | null>;
  validarChaveApi: Chamada<[id: string, hash: string]>;
  salvarChaveApi: Chamada<[id: string, hash: string]>;
  limparChaveApi: Chamada;
  proxy: Chamada<[], ProxyInfo>;
  salvarProxy: Chamada<[cfg: ProxyCfg], { proxy?: string; reconectado?: boolean }>;
  testarProxy: Chamada<[cfg: ProxyCfg], boolean>;
  lerLinkProxy: Chamada<[link: string], ProxyCfg>;
  conexoes: Chamada<[], Conexoes>;
  adicionarConexoes: Chamada<[entrada: string | ProxyCfg], ConexoesAdicionadas>;
  removerConexao: Chamada<[id: string], Conexoes>;
  testarConexoes: Chamada<[ids?: string[]], Conexoes>;
  usarConexao: Chamada<[id: string], { proxy?: string; reconectado?: boolean }>;
  usoCache: Chamada<[], UsoCache>;
  limparCaches: Chamada<[o: Partial<Record<CategoriaCache, boolean>>], CacheLimpo>;
  cifraLigar: Chamada<[senha: string]>;
  cifraDesligar: Chamada<[senha?: string]>;
  cifraDesbloquear: Chamada<[senha: string]>;
  cifraTrocar: Chamada<[atual: string, nova: string]>;
  verificarAtualizacao: Chamada<[forcar?: boolean], InfoAtualizacao>;
  ignorarAtualizacao: Chamada<[versao: string]>;
  abrirAtualizacao: Chamada;
  instalarAtualizacao: Chamada;
  aoProgressoAtualizacao: (fn: (progress: ProgressoAtualizacao) => void) => void;
  aoMudarEstado: (fn: (s: Estado) => void) => void;
}

declare global {
  interface Window { api: PreloadApi }
}

export const api: PreloadApi = window.api;

type Canal = { [K in keyof PreloadApi]: PreloadApi[K] extends Chamada<infer _A, infer _T> ? K : never }[keyof PreloadApi];
type Args<K extends Canal> = PreloadApi[K] extends Chamada<infer A, infer _T> ? A : never;
type Dado<K extends Canal> = PreloadApi[K] extends Chamada<infer _A, infer T> ? T : never;

/**
 * Calls an IPC channel. Returns the data (or `true` when the handler returned nothing), or `null`
 * after reporting the error through `aoFalhar` (the toast, by default).
 */
export async function chamar<K extends Canal>(
  canal: K,
  args: Args<K>,
  aoFalhar?: (erro: string) => void,
): Promise<Dado<K> | true | null> {
  const fn = api[canal] as unknown as (...a: unknown[]) => Promise<Resposta<Dado<K>>>;
  const r = await fn(...args);
  if (!r.ok) { aoFalhar?.(r.error); return null; }
  return r.data === undefined ? true : r.data;
}
