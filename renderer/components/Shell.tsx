import React, { memo, useLayoutEffect, useRef, useState } from 'react';
import { logado, mudar, useLoja, type Tela } from '../store';
import { cx } from '../util';

const TELAS: [Tela, string][] = [['unidade', 'Drive'], ['sync', 'Sync'], ['opcoes', 'Options'], ['registro', 'Log'], ['atualizacoes', 'Updates']];

function Aparencia() {
  const [tema, setTema] = useState(() => localStorage.getItem('tele2drive-theme') ?? 'system');
  useLayoutEffect(() => {
    if (tema === 'light' || tema === 'dark') document.documentElement.dataset.theme = tema;
    else delete document.documentElement.dataset.theme;
    localStorage.setItem('tele2drive-theme', tema);
  }, [tema]);
  return (
    <select className="tema" aria-label="Appearance" value={tema} onChange={(event) => setTema(event.target.value)}>
      <option value="system">System theme</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  );
}

export const Header = memo(function Header() {
  const v = useLoja((l) => ({
    temEstado: !!l.estado,
    logado: logado(l.estado),
    tela: l.tela,
    temUsuario: !!l.estado?.user,
    usuario: l.estado?.user ? (l.estado.user.name || l.estado.user.phone || '') : '',
    temAtualizacao: !!l.atualizacao,
  }));
  // Updates and appearance are available before sign-in; drive tools need an account.
  return (
    <header className="topo shrink-0">
      <div className="marca"><img src="../assets/icon.png" width="30" height="30" alt="" /><b>TeleDrive</b></div>
      <nav aria-label="Main" className={cx(!v.logado && 'oculto')}>
        {TELAS.map(([tela, nome]) => (
          <button key={tela} className={cx('nav', v.tela === tela && 'ativo')} data-tela={tela} aria-current={v.tela === tela ? 'page' : undefined}
            data-update={tela === 'atualizacoes' && v.temAtualizacao || undefined} onClick={() => mudar({ tela })}>{nome}</button>
        ))}
      </nav>
      <div className="topo-acoes">
        {v.temEstado && !v.logado && (
          <button className="sec" data-update={v.tela !== 'atualizacoes' && v.temAtualizacao || undefined}
            onClick={() => mudar({ tela: v.tela === 'atualizacoes' ? 'unidade' : 'atualizacoes' })}>
            {v.tela === 'atualizacoes' ? 'Back to sign-in' : 'Updates'}
          </button>
        )}
        <div className="usuario" id="usuario">{v.temUsuario && <>Signed in as<br /><b>{v.usuario}</b></>}</div>
        <Aparencia />
      </div>
    </header>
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
      <span>Maintained by sarthakkaushik927 · Original app created by Xerife Tech</span>
      <span id="versaoApp">{versao ? 'v' + versao : ''}</span>
    </footer>
  );
});

export const Toast = memo(function Toast() {
  const t = useLoja((l) => l.toast);
  return <div id="toast" className={cx('toast', t.erro && 'erro', !t.visivel && 'oculto')}>{t.msg}</div>;
});
