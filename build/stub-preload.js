// Preload stub for build/verify-login-flow.js: the real UI, but without the engine behind it.
'use strict';
const { contextBridge } = require('electron');

const canais = [
  'estado', 'enviarCodigo', 'entrar', 'senha', 'qrIniciar', 'qrCancelar', 'pararReconexao',
  'limparPrevias', 'montar', 'desmontar', 'instalarWinfsp', 'abrirUnidade', 'letras', 'backup',
  'conversas', 'salvarSync', 'sincronizar', 'buscarMudancas', 'reativarPasta', 'esquecerPasta',
  'sair', 'abrirDados', 'opcoes', 'salvarOpcoes', 'escolherPastaCache', 'validarChaveApi',
  'salvarChaveApi', 'limparChaveApi', 'proxy', 'salvarProxy', 'testarProxy', 'lerLinkProxy',
  'conexoes', 'adicionarConexoes', 'removerConexao', 'testarConexoes', 'usarConexao', 'usoCache', 'limparCaches',
  'pausarTransferencia', 'continuarTransferencia', 'cancelarTransferencia', 'pausarTudo', 'continuarTudo', 'limparRecentes',
  'cifraLigar', 'cifraDesligar', 'cifraDesbloquear', 'cifraTrocar',
  'verificarAtualizacao', 'ignorarAtualizacao', 'abrirAtualizacao', 'instalarAtualizacao',
];

let estadoAtual = { status: 'desconectado', hasApi: false, variante: 'public', user: null, qr: null, sync: { pastas: [] }, stats: { bytes: 0, files: 0, dirs: 0 }, freeLetters: ['T', 'U'], letter: 'T', previas: null, cifra: null, apiKey: null, winfsp: true, channel: null, activity: [], log: [] };
const api = {};
const respostas = {};
if (process.argv.includes('--update-probe')) {
  respostas.verificarAtualizacao = { ok: true, data: { disponivel: true, atual: '0.11.2-ci.9.1', versao: '0.11.2-ci.9.2' } };
}
const pendentes = {};
const chamadas = [];
for (const k of canais) api[k] = async (...a) => {
  chamadas.push({ canal: k, args: a });
  if (pendentes[k]) await pendentes[k].promise;
  return respostas[k] || { ok: true, data: {} };
};
api.__pausarResposta = (canal) => { pendentes[canal] = Promise.withResolvers(); };
api.__liberarResposta = (canal) => { pendentes[canal].resolve(); delete pendentes[canal]; };
// contextBridge copies values across worlds, so the call log is handed over through functions
// (a shared array would read as a frozen snapshot inside the page).
api.__chamadas = () => chamadas.map((c) => ({ canal: c.canal, args: c.args.slice() }));
api.__limparChamadas = () => { chamadas.length = 0; };
api.estado = async () => { chamadas.push({ canal: 'estado', args: [] }); return { ok: true, data: estadoAtual }; };
api.__setEstado = (s) => { estadoAtual = s; };
api.__setResposta = (canal, r) => { respostas[canal] = r; };
// The page subscribes to pushed state and errors; the probes push through these.
let ouvinteEstado = null;
let ouvinteErro = null;
let ouvinteProgresso = null;
api.aoProgressoAtualizacao = (fn) => { ouvinteProgresso = fn; };
api.__emitirProgresso = (progress) => { if (ouvinteProgresso) ouvinteProgresso(progress); };
api.aoMudarEstado = (fn) => { ouvinteEstado = fn; };
api.aoErro = (fn) => { ouvinteErro = fn; };
api.__emitirEstado = (s) => { if (ouvinteEstado) ouvinteEstado(s); };
api.__emitirErro = (m) => { if (ouvinteErro) ouvinteErro(m); };

contextBridge.exposeInMainWorld('api', api);
