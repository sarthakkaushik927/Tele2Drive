import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { Opcoes, OpcoesSalvar } from '../api';
import { chamar, mudar, toast, useLoja, type Secao } from '../store';
import { cx, fmt, num, useAcao } from '../util';
import { CartaoChaveApi, CartaoConta } from './AccountCards';
import { CartaoConexao } from './ConnectionManager';
import { CartaoCifra } from './EncryptionCard';
import { CartaoArmazenamento } from './StorageCard';

const SECOES: [Secao, string][] = [
  ['geral', 'General'], ['conexao', 'Connection'], ['envios', 'Uploads'],
  ['armazenamento', 'Storage & cache'], ['cifra', 'Encryption'], ['conta', 'Account & key'],
];
const PREVIAS: [number, string][] = [[0, 'Off (nothing is stored)'], [256, '256 MB'], [512, '512 MB'], [1024, '1 GB'], [2048, '2 GB'], [5120, '5 GB'], [10240, '10 GB']];

interface Form {
  autoMount: boolean; autoStart: boolean; volumeLabel: string; cacheSizeGB: string;
  modoEnvio: 'direto' | 'cache'; apagarAposEnvio: boolean; cachePreviasMB: string;
  linux: boolean; pastaCache: string;
}
const paraForm = (o: Opcoes): Form => ({
  autoMount: !!o.autoMount, autoStart: !!o.autoStart, volumeLabel: o.volumeLabel || 'TeleDrive',
  cacheSizeGB: String(o.cacheSizeGB ?? ''), modoEnvio: o.modoEnvio === 'cache' ? 'cache' : 'direto',
  apagarAposEnvio: o.apagarAposEnvio !== false,
  cachePreviasMB: String(o.cachePreviasMB ?? ''), linux: o.platform === 'linux', pastaCache: o.pastaCache || '',
});

/** One form for the saved options: each section edits and saves only its own fields. */
function useOpcoes(visivel: boolean) {
  const versao = useLoja((l) => l.opcoesVersao);
  const [form, setForm] = useState<Form | null>(null);
  const [salvando, executar] = useAcao();
  /** Without `campos` everything is reloaded; with it, unsaved edits of other sections survive. */
  const carregar = useCallback(async (campos?: (keyof Form)[]) => {
    const o = await chamar('opcoes', []);
    if (!o || o === true) return;
    const novo = paraForm(o);
    setForm((antes) => (antes && campos ? { ...antes, ...Object.fromEntries(campos.map((k) => [k, novo[k]])) } : novo));
  }, []);
  useEffect(() => { if (visivel) void carregar(); }, [visivel, versao, carregar]);
  const campo = <K extends keyof Form>(k: K, v: Form[K]) => setForm((x) => (x ? { ...x, [k]: v } : x));
  const salvar = (o: OpcoesSalvar) => executar(async () => {
    const r = await chamar('salvarOpcoes', [o]);
    if (!r) return false;
    const remontar = r !== true && typeof r === 'object' ? r.remontar : undefined;
    toast(remontar === 'feito' ? 'Settings saved. The drive was remounted to apply them.'
      : remontar === 'depois' ? 'Settings saved. They apply when the uploads finish and the drive is mounted again.' : 'Settings saved.');
    await carregar(Object.keys(o) as (keyof Form)[]);
    return true;
  });
  return { f: form, campo, salvar, salvando };
}
type Ops = ReturnType<typeof useOpcoes>;

function Geral({ f, campo, salvar, salvando }: Ops) {
  return (
    <div className="cartao">
      <label className="chave"><input type="checkbox" id="optAutoMount" checked={!!f?.autoMount} onChange={(e) => campo('autoMount', e.target.checked)} /> Mount the drive automatically on startup</label>
      <label className="chave"><input type="checkbox" id="optAutoStart" checked={!!f?.autoStart} disabled={!!f?.linux} onChange={(e) => campo('autoStart', e.target.checked)} /> Start at login (minimized to the tray)</label>
      <label>Mounted drive label<input id="optVolumeLabel" placeholder="TeleDrive" maxLength={32} value={f?.volumeLabel ?? ''} onChange={(e) => campo('volumeLabel', e.target.value)} /></label>
      <div className="acoes"><button className="prim" id="btSalvarGeral" disabled={salvando || !f}
        onClick={() => f && void salvar({ autoMount: f.autoMount, autoStart: f.autoStart, volumeLabel: f.volumeLabel })}>Save</button></div>
    </div>
  );
}

function Envios({ f, campo, salvar, salvando }: Ops) {
  return (
    <div className="cartao">
      <h2>How copies go to Telegram</h2>
      <label className="chave opcao"><input type="radio" name="modoEnvio" value="direto" checked={f?.modoEnvio === 'direto'} onChange={() => campo('modoEnvio', 'direto')} /><span><b>Direct upload (recommended)</b><br /><small>Files are staged locally before upload to support retrying and large files. Keep enough free space in your cache folder.</small></span></label>
      <label className="chave opcao"><input type="radio" name="modoEnvio" value="cache" checked={f?.modoEnvio === 'cache'} onChange={() => campo('modoEnvio', 'cache')} /><span><b>With disk cache</b><br /><small>Also caches the files you read, for editing in place (Word, Excel). This uses more space in the cache folder.</small></span></label>
      <label id="lblCache" className={cx(f?.modoEnvio !== 'cache' && 'oculto')}>Maximum upload cache size (GB)<input id="optCache" type="number" min="1" max="500" value={f?.cacheSizeGB ?? ''} onChange={(e) => campo('cacheSizeGB', e.target.value)} /></label>
      <h2>After an upload</h2>
      <label className="chave opcao"><input type="checkbox" id="optApagarAposEnvio" checked={!!f?.apagarAposEnvio} onChange={(e) => campo('apagarAposEnvio', e.target.checked)} /><span><b>Delete the local copy after upload</b><br /><small>Once Telegram has the whole file, its copy in the cache folder is removed. Turn this off to keep copies, so recent files reopen faster.</small></span></label>
      <div className="acoes"><button className="prim" id="btSalvarOpc" disabled={salvando || !f}
        onClick={() => f && void salvar({ modoEnvio: f.modoEnvio, cacheSizeGB: Number(f.cacheSizeGB), apagarAposEnvio: f.apagarAposEnvio })}>Save</button></div>
    </div>
  );
}

function Armazenamento({ f, campo, salvar, salvando, visivel }: Ops & { visivel: boolean }) {
  const info = useLoja((l) => {
    const s = l.estado;
    return {
      previas: s?.previas ? `In use: ${fmt(s.previas.bytes)} of ${fmt(s.previas.limite)} (${num(s.previas.arquivos)} previews)` : (s?.cachePreviasMB === 0 ? 'Off: nothing is stored on disk.' : ''),
      pastaCache: s?.pastaCache ?? '',
    };
  });
  const [pastaEscolhida, setPastaEscolhida] = useState<string | undefined>(undefined);   // undefined = unchanged; '' = default
  useEffect(() => { if (visivel) setPastaEscolhida(undefined); }, [visivel]);
  const previas = !f || !f.cachePreviasMB || PREVIAS.some(([mb]) => String(mb) === f.cachePreviasMB)
    ? PREVIAS : [...PREVIAS, [Number(f.cachePreviasMB), `${f.cachePreviasMB} MB`] as [number, string]];
  const textoPasta = pastaEscolhida === undefined ? (info.pastaCache || f?.pastaCache || '')
    : pastaEscolhida === '' ? 'Default folder (click Save)' : pastaEscolhida + '  (click Save)';
  const [escolhendo, escolher] = useAcao();
  const aoEscolher = () => escolher(async () => {
    const p = await chamar('escolherPastaCache', []);
    if (typeof p === 'string') setPastaEscolhida(p);
  });
  const aoSalvar = async () => {
    if (!f) return;
    const o: OpcoesSalvar = { cachePreviasMB: Number(f.cachePreviasMB) };
    if (pastaEscolhida !== undefined) o.pastaCache = pastaEscolhida;
    if (await salvar(o)) setPastaEscolhida(undefined);
  };
  return (
    <>
      <CartaoArmazenamento visivel={visivel} />
      <div className="cartao">
        <h2>Read cache size</h2>
        <p className="dica">Stores only the beginning of each file (what Windows uses for thumbnails and file information), so folders open fast.</p>
        <label>Maximum size<select id="optPrevias" value={f?.cachePreviasMB ?? '0'} onChange={(e) => campo('cachePreviasMB', e.target.value)}>
          {previas.map(([mb, nome]) => <option key={mb} value={String(mb)}>{nome}</option>)}
        </select></label>
        <p className="dica" id="infoPrevias">{info.previas}</p>
        <h2>Cache folder</h2>
        <p className="dica">To avoid filling drive C:, put the cache on another drive (e.g. D:).</p>
        <p className="dica caminho" id="infoPastaCache">{textoPasta}</p>
        <div className="acoes"><button className="sec" id="btPastaCache" disabled={escolhendo} onClick={aoEscolher}>Choose another folder...</button><button className="sec" id="btPastaPadrao" onClick={() => setPastaEscolhida('')}>Use the default folder</button></div>
        <div className="acoes"><button className="prim" id="btSalvarArmazenamento" disabled={salvando || !f} onClick={() => void aoSalvar()}>Save</button></div>
      </div>
    </>
  );
}

export const SettingsPanel = memo(function SettingsPanel({ visivel }: { visivel: boolean }) {
  const secao = useLoja((l) => l.secao);
  const ops = useOpcoes(visivel);
  const titulo = useRef<HTMLHeadingElement>(null);
  const abrir = (s: Secao) => {
    mudar({ secao: s });
    titulo.current?.closest('main')?.scrollTo({ top: 0 });
  };
  const corpo: Record<Secao, React.ReactNode> = {
    geral: <Geral {...ops} />,
    conexao: <CartaoConexao visivel={visivel && secao === 'conexao'} />,
    envios: <Envios {...ops} />,
    armazenamento: <Armazenamento {...ops} visivel={visivel && secao === 'armazenamento'} />,
    cifra: <CartaoCifra />,
    conta: <><CartaoConta /><CartaoChaveApi /></>,
  };
  // Sections stay mounted (hidden) so unsaved edits survive switching between them.
  return (
    <section id="telaOpcoes" className={cx('tela', !visivel && 'oculto')}>
      <h1 ref={titulo}>Settings</h1>
      <div className="ajustes">
        <nav className="ajustes-nav" aria-label="Settings sections">
          {SECOES.map(([s, nome]) => (
            <button key={s} data-secao={s} className={cx('secao', secao === s && 'ativo')} aria-current={secao === s ? 'true' : undefined} onClick={() => abrir(s)}>{nome}</button>
          ))}
        </nav>
        <div className="ajustes-corpo">
          {SECOES.map(([s, nome]) => (
            <section key={s} id={`secao-${s}`} className={cx('secao-corpo', secao !== s && 'oculto')} aria-labelledby={`titulo-${s}`}>
              <h2 className="secao-titulo" id={`titulo-${s}`}>{nome}</h2>
              {corpo[s]}
            </section>
          ))}
        </div>
      </div>
    </section>
  );
});
