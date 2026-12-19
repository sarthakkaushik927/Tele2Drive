import React, { memo, useLayoutEffect, useRef } from 'react';
import { chamar, logado, mudar, useLoja, type Tela } from '../store';
import { cx, useAcao } from '../util';
import { checarAtualizacao } from '../actions';

const TELAS: [Tela, string][] = [['unidade', 'Drive'], ['sync', 'Sync'], ['opcoes', 'Options'], ['registro', 'Log']];

export const Header = memo(function Header() {
  const v = useLoja((l) => ({
    temEstado: !!l.estado,
    logado: logado(l.estado),
    tela: l.tela,
    temUsuario: !!l.estado?.user,
    usuario: l.estado?.user ? (l.estado.user.name || l.estado.user.phone || '') : '',
  }));
  // The header carries navigation only after sign-in. Before that the window has a single job —
  // take the app key (public build) or show the QR code — so Options and Log stay out of the way.
  return (
    <header className="topo shrink-0">
      <div className="marca flex items-center">
        <img src="../assets/icon.png" alt="" />
        <div><b>Tele2Drive</b><small>Telegram as a drive</small></div>
      </div>
      <nav className={cx(v.temEstado && !v.logado && 'oculto')}>
        {TELAS.map(([tela, nome]) => (
          <button key={tela} className={cx('nav', v.tela === tela && 'ativo')} data-tela={tela} onClick={() => mudar({ tela })}>{nome}</button>
        ))}
      </nav>
      <div className="usuario" id="usuario">{v.temUsuario && <>Signed in as<br /><b>{v.usuario}</b></>}</div>
    </header>
  );
});

export const UpdateBanner = memo(function UpdateBanner() {
  const a = useLoja((l) => l.atualizacao);
  const [baixando, baixar] = useAcao();
  const ignorar = () => {
    const versao = a?.versao;
    mudar({ atualizacao: null });
    if (versao) void chamar('ignorarAtualizacao', [versao]);
  };
  return (
    <div className={cx('aviso atualizacao', !a && 'oculto')} id="avisoAtualizacao" data-versao={a?.versao}>
      <span id="txtAtualizacao">{a ? `Version ${a.versao} is available — you have ${a.atual}.` : ''}</span>
      {a?.percent !== undefined && <progress aria-label="Download progress" value={a.percent} max={100} />}
      <button className="prim" id="btBaixarAtualizacao" disabled={baixando || a?.percent !== undefined} onClick={() => baixar(() => a?.pronto ? chamar('instalarAtualizacao', []) : checarAtualizacao(true))}>
        {a?.pronto ? 'Install Update' : a?.percent !== undefined ? `Downloading ${a.percent}%` : 'Check for updates'}
      </button>
      <button className="sec" id="btIgnorarAtualizacao" disabled={baixando || a?.percent !== undefined} onClick={ignorar}>Skip this version</button>
    </div>
  );
});

export const LogPanel = memo(function LogPanel({ visivel }: { visivel: boolean }) {
  // Only follow the log while it is on screen: no layout work for a hidden <pre>.
  const texto = useLoja((l) => (visivel && l.estado ? l.estado.log.join('\n') : null));
  const ref = useRef<HTMLPreElement>(null);
  const noFim = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && noFim.current) el.scrollTop = el.scrollHeight;
  }, [texto]);
  const aoRolar = () => {
    const el = ref.current;
    if (el) noFim.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 10;
  };
  return (
    <section id="telaRegistro" className={cx('tela', !visivel && 'oculto')}>
      <h1>Log</h1>
      <pre id="log" className="log" ref={ref} onScroll={aoRolar}>{texto ?? ''}</pre>
    </section>
  );
});

export const Footer = memo(function Footer() {
  const versao = useLoja((l) => l.estado?.versao);
  return (
    <footer className="rodape shrink-0">
      <span>Modified by <b>dimzfrantic</b> · Based on Xerife TeleDisco</span>
      <span id="versaoApp">{versao ? 'v' + versao : ''}</span>
    </footer>
  );
});

export const Toast = memo(function Toast() {
  const t = useLoja((l) => l.toast);
  return <div id="toast" className={cx('toast', t.erro && 'erro', !t.visivel && 'oculto')}>{t.msg}</div>;
});
