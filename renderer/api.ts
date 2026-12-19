// Typed view of the preload bridge (preload.js). The bridge itself is the security boundary and
// must not change; this file only describes it so the React components get type checking.

export type Resposta<T = unknown> = { ok: true; data?: T } | { ok: false; error: string };

export interface Usuario { name?: string; phone?: string }
export interface Montagem { letter: string; mode: 'rclone' | string; path?: string }
export interface Atividade { type: string; name: string; done: number; total?: number }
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
export interface MiniaturasInfo { ligado?: boolean; ativo?: boolean; rodando?: boolean; feitos: number; total: number }
export interface PreviasInfo { bytes: number; limite: number; arquivos: number }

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
  log: string[];
  sync?: SyncInfo | null;
  previas: PreviasInfo | null;
  miniaturas: MiniaturasInfo | null;
}

export interface Opcoes {
  autoMount: boolean;
  autoStart: boolean;
  platform?: string;
  cacheSizeGB: number;
  volumeLabel?: string;
  miniaturas: boolean;
  modoEnvio: 'direto' | 'cache';
  cachePreviasMB: number;
  pastaCache: string;
}
export interface OpcoesSalvar extends Omit<Opcoes, 'platform' | 'pastaCache'> { pastaCache?: string }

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
export interface InfoAtualizacao { disponivel?: boolean; atual?: string; versao?: string; url?: string }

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
  cifraLigar: Chamada<[senha: string]>;
  cifraDesligar: Chamada<[senha?: string]>;
  cifraDesbloquear: Chamada<[senha: string]>;
  cifraTrocar: Chamada<[atual: string, nova: string]>;
  verificarAtualizacao: Chamada<[forcar?: boolean], InfoAtualizacao>;
  ignorarAtualizacao: Chamada<[versao: string]>;
  abrirAtualizacao: Chamada;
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
