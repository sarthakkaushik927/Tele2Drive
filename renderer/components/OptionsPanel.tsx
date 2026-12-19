import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { api, type OpcoesSalvar } from '../api';
import { checarAtualizacao, salvarChaveApi } from '../actions';
import { chamar, recarregarEstado, recarregarOpcoes, toast, useLoja } from '../store';
import { cx, fmt, num, useAcao } from '../util';

const PREVIAS: [number, string][] = [[0, 'Off (nothing is stored)'], [256, '256 MB'], [512, '512 MB'], [1024, '1 GB'], [2048, '2 GB'], [5120, '5 GB'], [10240, '10 GB']];

interface Form {
  autoMount: boolean; autoStart: boolean; volumeLabel: string; cacheSizeGB: string;
  miniaturas: boolean; modoEnvio: 'direto' | 'cache'; cachePreviasMB: string;
  linux: boolean; semMiniaturas: boolean; pastaCache: string;
}

/** Upload, cache and thumbnail options: loaded from the main process whenever the tab opens. */
function CartaoOpcoes({ visivel }: { visivel: boolean }) {
  const versao = useLoja((l) => l.opcoesVersao);
  const info = useLoja((l) => {
    const s = l.estado;
    const mi = s?.miniaturas;
    return {
      miniaturas: !mi || !mi.ligado ? 'Off.' : !s?.mounted ? 'Starts when the drive is mounted.'
        : mi.total ? `${num(mi.feitos)} of ${num(mi.total)} ready${mi.rodando ? ' — preparing...' : mi.feitos >= mi.total ? ' ✓' : ''}` : (mi.ativo ? 'Starting...' : ''),
      previas: s?.previas ? `In use: ${fmt(s.previas.bytes)} of ${fmt(s.previas.limite)} (${num(s.previas.arquivos)} previews)` : (s?.cachePreviasMB === 0 ? 'Off: nothing is stored on disk.' : ''),
      pastaCache: s?.pastaCache ?? '',
    };
  });
  const [form, setForm] = useState<Form | null>(null);
  const [pastaEscolhida, setPastaEscolhida] = useState<string | undefined>(undefined);   // undefined = unchanged; '' = default

  const carregar = useCallback(async () => {
    const o = await chamar('opcoes', []);
    if (!o || o === true) return;
    setForm({
      autoMount: !!o.autoMount, autoStart: !!o.autoStart, volumeLabel: o.volumeLabel || 'Tele2Drive',
      cacheSizeGB: String(o.cacheSizeGB ?? ''), miniaturas: !!o.miniaturas, modoEnvio: o.modoEnvio === 'cache' ? 'cache' : 'direto',
      cachePreviasMB: String(o.cachePreviasMB ?? ''), linux: o.platform === 'linux', semMiniaturas: !!o.platform && o.platform !== 'win32',
      pastaCache: o.pastaCache || '',
    });
    setPastaEscolhida(undefined);
  }, []);
  useEffect(() => { if (visivel) void carregar(); }, [visivel, versao, carregar]);

  const f = form;
  const campo = <K extends keyof Form>(k: K, v: Form[K]) => setForm((x) => (x ? { ...x, [k]: v } : x));
  const previas = !f || !f.cachePreviasMB || PREVIAS.some(([mb]) => String(mb) === f.cachePreviasMB)
    ? PREVIAS : [...PREVIAS, [Number(f.cachePreviasMB), `${f.cachePreviasMB} MB`] as [number, string]];
  const textoPasta = pastaEscolhida === undefined ? (info.pastaCache || f?.pastaCache || '')
    : pastaEscolhida === '' ? 'Default folder (click Save)' : pastaEscolhida + '  (click Save)';

  const [escolhendo, escolher] = useAcao();
  const aoEscolher = () => escolher(async () => {
    const p = await chamar('escolherPastaCache', []);
    if (typeof p === 'string') setPastaEscolhida(p);
  });
  const [salvando, salvar] = useAcao();
  const aoSalvar = () => salvar(async () => {
    if (!f) return;
    const o: OpcoesSalvar = {
      autoMount: f.autoMount, autoStart: f.autoStart, volumeLabel: f.volumeLabel, cacheSizeGB: Number(f.cacheSizeGB),
      miniaturas: f.miniaturas, modoEnvio: f.modoEnvio, cachePreviasMB: Number(f.cachePreviasMB),
    };
    if (pastaEscolhida !== undefined) o.pastaCache = pastaEscolhida;
    const r = await chamar('salvarOpcoes', [o]);
    if (!r) return;
    setPastaEscolhida(undefined);
    const remontar = r !== true && typeof r === 'object' ? r.remontar : undefined;
    toast(remontar === 'feito' ? 'Options saved. The drive was remounted with the new mode.' : remontar === 'depois' ? 'Options saved. The new mode applies when the uploads finish and the drive is mounted again.' : 'Options saved.');
    await carregar();
  });
  const [limpando, limpar] = useAcao();
  const aoLimpar = () => limpar(async () => { if (await chamar('limparPrevias', [])) toast('Read cache cleared.'); });

  return (
    <div className="cartao">
      <label className="chave"><input type="checkbox" id="optAutoMount" checked={!!f?.autoMount} onChange={(e) => campo('autoMount', e.target.checked)} /> Mount the drive automatically on startup</label>
      <label className="chave"><input type="checkbox" id="optAutoStart" checked={!!f?.autoStart} disabled={!!f?.linux} onChange={(e) => campo('autoStart', e.target.checked)} /> Start at login (minimized to the tray)</label>
      <label>Mounted drive label<input id="optVolumeLabel" placeholder="Tele2Drive" maxLength={32} value={f?.volumeLabel ?? ''} onChange={(e) => campo('volumeLabel', e.target.value)} /></label>
      <h2>How copies go to Telegram</h2>
      <label className="chave opcao"><input type="radio" name="modoEnvio" value="direto" checked={f?.modoEnvio === 'direto'} onChange={() => campo('modoEnvio', 'direto')} /><span><b>Direct upload (recommended)</b><br /><small>Files are staged locally before upload to support retrying and large files. Keep enough free space in your selected cache folder; completed uploads are cleaned up.</small></span></label>
      <label className="chave opcao"><input type="radio" name="modoEnvio" value="cache" checked={f?.modoEnvio === 'cache'} onChange={() => campo('modoEnvio', 'cache')} /><span><b>With disk cache</b><br /><small>Keep a full read and write cache for faster copying, background uploads, and editing files in place (Word, Excel). This uses more space in the cache folder.</small></span></label>
      <label id="lblCache" className={cx(f?.modoEnvio !== 'cache' && 'oculto')}>Maximum upload cache size (GB)<input id="optCache" type="number" min="1" max="500" value={f?.cacheSizeGB ?? ''} onChange={(e) => campo('cacheSizeGB', e.target.value)} /></label>
      <h2>Read cache (icons and thumbnails)</h2>
      <p className="dica">Stores only the beginning of each file (what Windows uses for thumbnails and file information), so folders open fast. Choose how much space it may use.</p>
      <label>Maximum size<select id="optPrevias" value={f?.cachePreviasMB ?? '0'} onChange={(e) => campo('cachePreviasMB', e.target.value)}>
        {previas.map(([mb, nome]) => <option key={mb} value={String(mb)}>{nome}</option>)}
      </select></label>
      <p className="dica" id="infoPrevias">{info.previas}</p>
      <h2>Cache folder</h2>
      <p className="dica">To avoid filling drive C:, put the cache on another drive (e.g. D:).</p>
      <p className="dica caminho" id="infoPastaCache">{textoPasta}</p>
      <div className="acoes"><button className="sec" id="btPastaCache" disabled={escolhendo} onClick={aoEscolher}>Choose another folder...</button><button className="sec" id="btPastaPadrao" onClick={() => setPastaEscolhida('')}>Use the default folder</button></div>
      <h2>Icons and thumbnails</h2>
      <label className="chave"><input type="checkbox" id="optMiniaturas" checked={!!f?.miniaturas} disabled={!!f?.semMiniaturas} onChange={(e) => campo('miniaturas', e.target.checked)} /> Preload icons and thumbnails for opened folders (Windows)</label>
      <p className="dica">Optional. Off by default to avoid background disk, CPU and network activity.</p>
      <p className="dica" id="infoMiniaturas">{info.miniaturas}</p>
      <div className="acoes"><button className="prim" id="btSalvarOpc" disabled={salvando || !f} onClick={aoSalvar}>Save</button><button className="sec" id="btLimparPrevias" disabled={limpando} onClick={aoLimpar}>Clear read cache</button></div>
    </div>
  );
}

const SENHAS = ['cifraSenha1', 'cifraSenha2', 'cifraSenhaDesbloq', 'cifraAtual', 'cifraNova1', 'cifraNova2'] as const;
type CampoSenha = typeof SENHAS[number];

function CartaoCifra() {
  const c = useLoja((l) => l.estado?.cifra ?? null);
  const refs = useRef<Partial<Record<CampoSenha, HTMLInputElement | null>>>({});
  const senha = (k: CampoSenha) => refs.current[k]?.value ?? '';
  const limpaSenhas = () => { for (const k of SENHAS) { const el = refs.current[k]; if (el) el.value = ''; } };
  const reg = (k: CampoSenha) => (el: HTMLInputElement | null) => { refs.current[k] = el; };
  const [cifrarLocal, setCifrarLocal] = useState<boolean | null>(null);

  const [ligando, ligar] = useAcao();
  const aoLigar = () => ligar(async () => {
    if (senha('cifraSenha1').length < 6) { toast('The password must be at least 6 characters.', true); return; }
    if (senha('cifraSenha1') !== senha('cifraSenha2')) { toast('The two passwords are not the same.', true); return; }
    if (!confirm('Write this password down somewhere safe. If you forget it, nobody can open the encrypted files. Turn on encryption?')) return;
    if (await chamar('cifraLigar', [senha('cifraSenha1')])) { limpaSenhas(); toast('Encryption on.'); }
  });
  const [desbloqueando, desbloquear] = useAcao();
  const aoDesbloquear = () => desbloquear(async () => {
    if (await chamar('cifraDesbloquear', [senha('cifraSenhaDesbloq')])) { limpaSenhas(); toast('Password accepted: the encrypted files open here now.'); }
  });
  const aoCifrar = async (v: boolean) => {
    setCifrarLocal(v);
    try {
      const r = await chamar(v ? 'cifraLigar' : 'cifraDesligar', ['']);
      if (r) toast(v ? 'The next files will be encrypted.' : 'Encryption off for the next uploads.');
    } finally { setCifrarLocal(null); }
  };
  const [trocando, trocar] = useAcao();
  const aoTrocar = () => trocar(async () => {
    if (senha('cifraNova1') !== senha('cifraNova2')) { toast('The two new passwords are not the same.', true); return; }
    if (await chamar('cifraTrocar', [senha('cifraAtual'), senha('cifraNova1')])) { limpaSenhas(); toast('Password changed.'); }
  });

  const status = !c ? '' : !c.existe ? 'Off.'
    : c.precisaSenha ? 'This account has encrypted files. Enter the password to open them on this computer.'
    : c.ligado ? '🔒 On: the next uploaded files are encrypted.' : 'Off for the next uploads (files already encrypted still open).';
  return (
    <div className="cartao">
      <h2>File encryption (optional)</h2>
      <p className="dica">Comes turned off. When you turn it on, every file you upload is <b>encrypted here on your computer</b> (AES-256) before going to Telegram. There it stays as a scrambled file with a random name: <b>nobody can open it</b>, not even Telegram itself, nor anyone who gets into your account. It only opens through Tele2Drive, with your account and your encryption password.</p>
      <div className="aviso">If you forget that password, the encrypted files cannot be recovered by anyone. And they don't open in the Telegram app on your phone, only through Tele2Drive. Files already in the drive don't change: it applies to the next uploads.</div>
      <p className="dica" id="cifraStatus">{status}</p>
      <div id="cifraNova" className={cx(!(c && !c.existe) && 'oculto')}>
        <div className="linha">
          <label>Create a password (at least 6 characters)<input type="password" id="cifraSenha1" ref={reg('cifraSenha1')} autoComplete="new-password" /></label>
          <label>Repeat the password<input type="password" id="cifraSenha2" ref={reg('cifraSenha2')} autoComplete="new-password" /></label>
        </div>
        <div className="acoes"><button className="prim" id="btCifraLigar" disabled={ligando} onClick={aoLigar}>Turn on encryption</button></div>
      </div>
      <div id="cifraDesbloq" className={cx(!c?.precisaSenha && 'oculto')}>
        <div className="linha"><label>Encryption password<input type="password" id="cifraSenhaDesbloq" ref={reg('cifraSenhaDesbloq')} autoComplete="off" /></label></div>
        <div className="acoes"><button className="prim" id="btCifraDesbloq" disabled={desbloqueando} onClick={aoDesbloquear}>Unlock on this computer</button></div>
      </div>
      <div id="cifraAtiva" className={cx(!(c && c.existe && c.desbloqueada) && 'oculto')}>
        <label className="chave"><input type="checkbox" id="optCifrar" checked={cifrarLocal ?? !!c?.ligado} disabled={cifrarLocal !== null} onChange={(e) => void aoCifrar(e.target.checked)} /> Encrypt the next uploaded files</label>
        <details>
          <summary>Change password</summary>
          <div className="linha">
            <label>Current password<input type="password" id="cifraAtual" ref={reg('cifraAtual')} autoComplete="off" /></label>
            <label>New password<input type="password" id="cifraNova1" ref={reg('cifraNova1')} autoComplete="new-password" /></label>
            <label>Repeat the new one<input type="password" id="cifraNova2" ref={reg('cifraNova2')} autoComplete="new-password" /></label>
          </div>
          <div className="acoes"><button className="sec" id="btCifraTrocar" disabled={trocando} onClick={aoTrocar}>Change password</button></div>
        </details>
      </div>
    </div>
  );
}

function CartaoChaveApi() {
  const k = useLoja((l) => l.estado?.apiKey ?? null);
  const idRef = useRef<HTMLInputElement>(null);
  const hashRef = useRef<HTMLInputElement>(null);
  const [salvando, salvar] = useAcao();
  const aoSalvar = () => salvar(async () => {
    if (await salvarChaveApi(idRef.current?.value ?? '', hashRef.current?.value ?? '', false)) {
      if (idRef.current) idRef.current.value = '';
      if (hashRef.current) hashRef.current.value = '';
    }
  });
  const [limpando, limpar] = useAcao();
  const aoLimpar = () => limpar(async () => {
    if (!confirm('Go back to the key built into this copy? You will be signed out if you are logged in.')) return;
    if (await chamar('limparChaveApi', [])) { toast('Back to the built-in key.'); recarregarOpcoes(); await recarregarEstado(); }
  });
  return (
    <div className="cartao">
      <h2>Telegram app key</h2>
      <p className="dica" id="chaveIntro">{!k ? 'Tele2Drive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org.'
        : k.source === 'none' ? 'This build does not include an app key. Register your own at my.telegram.org (API development tools) and paste api_id and api_hash below.'
        : 'Tele2Drive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org. This build ships with one; you can use your own instead.'}</p>
      <p className="dica" id="chaveStatus">{!k ? '' : k.source === 'user' ? `Using your own key (api_id ${k.apiId}).`
        : k.source === 'builtin' ? `Using the key built into this copy (api_id ${k.apiId}).`
        : 'No app key yet: enter your own below to be able to sign in.'}</p>
      <details className="avancado" id="chaveDetalhes" open={k ? k.source !== 'builtin' : undefined}>
        <summary>Use my own api_id and api_hash</summary>
        <div className="linha">
          <label>api_id<input id="apiId" ref={idRef} inputMode="numeric" placeholder="1234567" autoComplete="off" /></label>
          <label>api_hash<input id="apiHash" ref={hashRef} type="password" placeholder="32 hex characters" autoComplete="off" /></label>
        </div>
        <p className="dica">Get them at my.telegram.org → API development tools. Keep api_hash private: it is never shown again after saving. Changing the key signs you out.</p>
        <div className="acoes">
          <button className="prim" id="btSalvarChave" disabled={salvando} onClick={aoSalvar}>Save key</button>
          <button className="sec" id="btLimparChave" disabled={limpando || (!!k && k.source !== 'user')} onClick={aoLimpar}>Use the built-in key</button>
        </div>
      </details>
    </div>
  );
}

function CartaoConta() {
  const canal = useLoja((l) => l.estado?.channel?.title ?? 'Tele2Drive');
  const [salvando, salvar] = useAcao();
  const [checando, checar] = useAcao();
  const [saindo, sair] = useAcao();
  const aoSair = () => sair(async () => {
    if (!confirm('Sign out? The drive will be unmounted. The files stay in the Telegram channel.')) return;
    await chamar('sair', []);
  });
  return (
    <div className="cartao">
      <h2>Account and data</h2>
      <p className="dica">Files are stored in the private channel <b id="nomeCanal">{canal}</b>. The index (names and folders) is also saved in the channel, pinned.</p>
      <div className="acoes">
        <button className="sec" id="btBackup" disabled={salvando} onClick={() => salvar(async () => { if (await chamar('backup', [])) toast('Index saved to the channel.'); })}>Save index to Telegram now</button>
        <button className="sec" id="btDados" onClick={() => void api.abrirDados()}>Open data folder</button>
        <button className="sec" id="btChecarAtualizacao" disabled={checando} onClick={() => checar(() => checarAtualizacao(true))}>Check for updates</button>
        <button className="perigo" id="btSair" disabled={saindo} onClick={aoSair}>Sign out</button>
      </div>
    </div>
  );
}

export const OptionsPanel = memo(function OptionsPanel({ visivel }: { visivel: boolean }) {
  return (
    <section id="telaOpcoes" className={cx('tela', !visivel && 'oculto')}>
      <h1>Options</h1>
      <CartaoOpcoes visivel={visivel} />
      <CartaoCifra />
      <CartaoChaveApi />
      <CartaoConta />
    </section>
  );
});
