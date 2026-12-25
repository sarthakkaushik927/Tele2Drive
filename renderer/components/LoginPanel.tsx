import React, { memo, useRef, useState } from 'react';
import { api } from '../api';
import { salvarChaveApi, trocarConexao } from '../actions';
import { aplicarEstado, chamar, ler, mudar, mudarUi, noPassoConexao, pedirQrDeNovo, recarregarEstado, toast, useLoja, type Aba } from '../store';
import { cx, focarDepois, normalizaTelefone, useAcao } from '../util';
import { PassoConexao } from './ConnectionManager';

const BETA = <div className="aviso beta">⚠️ <b>Beta version.</b> TeleDrive is still being tested: only use it with files you have a copy of somewhere else. Don't put your only personal or important files here for now.</div>;
export { BETA };

/** Credential inputs stay uncontrolled: their values never go into the store or a re-render. */
const valor = (r: React.RefObject<HTMLInputElement | null>) => r.current?.value ?? '';

function CartaoChave({ visivel, editando }: { visivel: boolean; editando: boolean }) {
  const idRef = useRef<HTMLInputElement>(null);
  const hashRef = useRef<HTMLInputElement>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, executar] = useAcao();
  const [verificando, setVerificando] = useState(false);
  const salvar = () => executar(async () => {
    setErro(null);
    const primeiraVez = !ler().estado?.hasApi;
    setVerificando(primeiraVez);
    try {
      if (await salvarChaveApi(valor(idRef), valor(hashRef), primeiraVez, setErro)) {
        if (idRef.current) idRef.current.value = '';
        if (hashRef.current) hashRef.current.value = '';
      }
    } finally { setVerificando(false); }
  });
  const cancelar = () => { pedirQrDeNovo(); mudarUi({ editandoChave: false }); void recarregarEstado(); };
  return (
    <div className={cx('cartao', !visivel && 'oculto')} id="passoChave">
      <h2>Telegram app key</h2>
      <p className="dica">TeleDrive talks to Telegram with an app key registered at <b>my.telegram.org</b> → API development tools. Create one (free), then paste the two values here. They are stored on this computer only.</p>
      <div className="linha">
        <label>api_id<input id="apiIdLogin" ref={idRef} inputMode="numeric" placeholder="1234567" autoComplete="off" /></label>
        <label>api_hash<input id="apiHashLogin" ref={hashRef} type="password" placeholder="32 hex characters" autoComplete="off" /></label>
      </div>
      <p className={cx('erro-inline', erro === null && 'oculto')} id="erroChave">{erro}</p>
      <div className="acoes">
        <button className="prim" id="btSalvarChaveLogin" disabled={ocupado} onClick={salvar}>{verificando ? 'Checking with Telegram...' : 'Save and continue'}</button>
        <button className={cx('sec', !editando && 'oculto')} id="btCancelarChave" onClick={cancelar}>Back to sign in</button>
      </div>
    </div>
  );
}

function CartaoTelefone({ visivel }: { visivel: boolean }) {
  const tel = useRef<HTMLInputElement>(null);
  const cod = useRef<HTMLInputElement>(null);
  const senha = useRef<HTMLInputElement>(null);
  const [previa, setPrevia] = useState('');
  const [dicaCod, setDicaCod] = useState('Enter the code that arrived in your Telegram app.');
  const [enviando, enviar] = useAcao();
  const [entrando, entrar] = useAcao();
  const [confirmando, confirmar] = useAcao();
  const status = useLoja((l) => l.estado?.status);

  const atualizarPrevia = () => {
    const v = valor(tel).trim();
    const n = normalizaTelefone(v);
    setPrevia(v ? (n ? 'The code will be sent to: ' + n : 'Incomplete number: include the country code, e.g. +1 555 000 0000.') : '');
  };
  const enviarCodigo = () => enviar(async () => {
    const r = await chamar('enviarCodigo', [valor(tel)]);
    if (!r) return;
    setDicaCod(r !== true && r.viaApp ? 'The code arrived in the Telegram app (chat "Telegram").' : 'The code was sent by SMS.');
    focarDepois(cod.current);
  });
  const fazerLogin = () => entrar(async () => {
    const r = await chamar('entrar', [valor(cod)]);
    const precisaSenha = !!r && r !== true && !!r.needPassword;
    if (r && !precisaSenha) toast('Signed in! Mounting the drive...');
    if (precisaSenha) focarDepois(senha.current);
  });
  const enviarSenha = () => confirmar(async () => {
    const r = await chamar('senha', [valor(senha)]);
    if (senha.current) senha.current.value = '';
    if (r) toast('Signed in! Mounting the drive...');
  });
  const voltar = () => {
    mudar({ aba: 'tel' });
    const s = ler().estado;
    if (s) aplicarEstado({ ...s, status: 'desconectado' });
  };
  const enter = (fn: () => unknown) => (e: React.KeyboardEvent) => { if (e.key === 'Enter') void fn(); };

  return (
    <>
      <div className={cx('cartao', !visivel && 'oculto')} id="passoTel">
        <h2>Your number</h2>
        <label>Your Telegram number (with country code)<input id="tel" ref={tel} placeholder="+1 555 000 0000" inputMode="tel" autoComplete="off" onInput={atualizarPrevia} onKeyDown={enter(enviarCodigo)} /></label>
        <p className="dica" id="telPrevia">{previa}</p>
        <div className="acoes"><button className="prim" id="btCodigo" disabled={enviando} onClick={enviarCodigo}>Send code</button></div>
      </div>
      <div className={cx('cartao', status !== 'aguardando-codigo' && 'oculto')} id="passoCod">
        <h2>Code</h2>
        <p className="dica" id="dicaCod">{dicaCod}</p>
        <label>Code<input id="cod" ref={cod} inputMode="numeric" maxLength={8} placeholder="12345" onKeyDown={enter(fazerLogin)} /></label>
        <div className="acoes"><button className="prim" id="btEntrar" disabled={entrando} onClick={fazerLogin}>Sign in</button><button className="sec" id="btVoltarTel" onClick={voltar}>Back</button></div>
      </div>
      <div className={cx('cartao', status !== 'aguardando-senha' && 'oculto')} id="passoSenha">
        <h2>Two-step verification</h2>
        <p className="dica">Your account has a two-step password. Enter it to finish.</p>
        <label>Telegram cloud password<input id="senha" ref={senha} type="password" autoComplete="off" onKeyDown={enter(enviarSenha)} /></label>
        <div className="acoes"><button className="prim" id="btSenha" disabled={confirmando} onClick={enviarSenha}>Confirm</button></div>
      </div>
    </>
  );
}

export const LoginPanel = memo(function LoginPanel({ visivel }: { visivel: boolean }) {
  const v = useLoja((l) => {
    const s = l.estado;
    return {
      temEstado: !!s,
      hasApi: !!s?.hasApi,
      publico: s?.variante === 'public',
      status: s?.status ?? '',
      semRede: !!s?.semRede,
      qr: s?.qr?.dataUrl ?? null,
      aba: l.aba,
      editando: l.editandoChave,
      passo: noPassoConexao(l),
      escolhida: s?.conexaoEscolhida !== false,
      conexao: s?.conexoes?.lista?.find((c) => c.ativa) ?? null,
    };
  });
  // Step 1 (connection) owns the screen before the app key and the QR/phone login.
  const semChave = v.temEstado && !v.hasApi && !v.passo;
  // The key form owns the screen when there is no key yet (first run of the public build) or when
  // the user asked to change it from the login screen.
  const formChave = !v.passo && (semChave || v.editando);
  const inicio = !v.passo && (!v.temEstado || v.status === 'desconectado' || v.status === 'aguardando-qr');
  const podeTrocarConexao = !v.passo && (inicio || v.status === 'reconectando');

  const trocarAba = (aba: Aba) => {
    if (aba === 'tel') { void api.qrCancelar(); focarDepois(document.getElementById('tel')); }
    else pedirQrDeNovo(); // generates the QR again
    mudarUi({ aba });
  };
  const trocarChave = () => { mudarUi({ editandoChave: true }); void recarregarEstado(); };
  const outraConta = () => { pedirQrDeNovo(); void api.pararReconexao(); };

  return (
    <section id="telaLogin" className={cx('tela', semChave && 'modo-chave', !visivel && 'oculto')}>
      <h1>{v.passo ? 'Choose your connection' : <>Sign in to <span className="neon">Telegram</span></>}</h1>
      <p className="sub">{v.passo
        ? 'Test how this computer reaches Telegram, then pick the connection to sign in with. If Telegram is blocked or slow on your network, add a proxy.'
        : 'After signing in, TeleDrive reconnects to your existing storage channel or creates one, then mounts the drive.'}</p>
      {v.passo ? visivel && <PassoConexao podeVoltar={v.escolhida} /> : BETA}
      <p className={cx('erro-inline', !semChave && 'oculto')} id="semChave">This copy has no Telegram app key yet. Enter your own api_id and api_hash below to be able to sign in.</p>
      <CartaoChave visivel={formChave} editando={v.editando} />
      <div className={cx('cartao', (v.passo || v.status !== 'reconectando') && 'oculto')} id="passoReconectando">
        <h2>Signing in to your account...</h2>
        <p className="dica" id="dicaReconectando">{v.semRede ? 'No internet, or Telegram did not answer. Retrying on its own... (your login is still saved)' : 'Using your saved login. No need to scan again.'}</p>
        <div className="barra"><i className="anda"></i></div>
        <div className="acoes"><button className="sec" id="btOutraConta" onClick={outraConta}>Sign in with another account</button></div>
      </div>
      <div className={cx('abas', (!inicio || formChave) && 'oculto')} id="abas">
        <button className={cx('aba', v.aba === 'qr' && 'ativo')} data-aba="qr" onClick={() => trocarAba('qr')}>QR Code</button>
        <button className={cx('aba', v.aba === 'tel' && 'ativo')} data-aba="tel" onClick={() => trocarAba('tel')}>Phone</button>
      </div>
      <div className={cx('cartao qrcartao', (formChave || !(inicio && v.aba === 'qr')) && 'oculto')} id="passoQr">
        <div className="qrbox">
          <img id="qrImg" alt="Login QR Code" src={v.qr ?? undefined} />
          <div id="qrCarregando" className={cx('qrcarr', v.qr && 'oculto')}>Generating QR Code…</div>
        </div>
        <ol className="passos">
          <li>Open <b>Telegram</b> on your phone.</li>
          <li>Go to <b>Settings → Devices → Link Desktop Device</b>.</li>
          <li>Point your camera at this QR Code.</li>
        </ol>
      </div>
      <CartaoTelefone visivel={!formChave && inicio && v.aba === 'tel'} />
      <div className={cx('linha-conexao', !podeTrocarConexao && 'oculto')} id="linhaConexao">
        <span className="dica">Connection: <b id="conexaoAtual">{!v.conexao || v.conexao.type === 'none' ? 'Direct (no proxy)' : v.conexao.descricao}</b></span>
        <button className="sec" id="btConexao" onClick={trocarConexao}>Change</button>
      </div>
      <div className={cx('acoes', !(v.publico && !formChave && !v.passo) && 'oculto')} id="linhaTrocarChave"><button className="sec" id="btTrocarChave" onClick={trocarChave}>Change app key</button></div>
    </section>
  );
});
