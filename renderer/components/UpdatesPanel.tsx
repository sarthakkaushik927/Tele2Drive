import React, { memo, useState } from 'react';
import { checarAtualizacao } from '../actions';
import { api } from '../api';
import { mudar, useLoja } from '../store';
import { cx, useAcao } from '../util';

export const UpdatesPanel = memo(function UpdatesPanel({ visivel }: { visivel: boolean }) {
  const a = useLoja((l) => l.atualizacao);
  const instalado = useLoja((l) => l.versaoInstalada || l.estado?.versao || '');
  const [ocupado, executar] = useAcao();
  const [resultado, setResultado] = useState('');
  const [erro, setErro] = useState('');

  const acao = () => executar(async () => {
    setErro('');
    setResultado('');
    if (!a?.pronto) {
      const novo = await checarAtualizacao(true, setErro);
      if (novo && !novo.disponivel) setResultado('You are up to date.');
      return;
    }
    const resposta = await api.instalarAtualizacao();
    if (!resposta.ok) setErro(resposta.error);
  });

  const ignorar = (versao: string) => executar(async () => {
    setErro('');
    const resposta = await api.ignorarAtualizacao(versao);
    if (resposta.ok) {
      mudar({ atualizacao: null });
      setResultado('Version skipped.');
    } else setErro(resposta.error);
  });

  const percent = a?.percent;
  const status = a?.pronto ? `Build ${a.versao} is verified and ready to install.`
    : percent !== undefined ? `Downloading build ${a?.versao} · ${percent}%`
    : a ? `Build ${a.versao} is available.`
    : resultado || 'Check GitHub for the latest TeleDrive build.';

  return (
    <section id="telaAtualizacoes" className={cx('tela', !visivel && 'oculto')} aria-labelledby="tituloAtualizacoes">
      <h1 id="tituloAtualizacoes">Updates</h1>
      <div className="cartao update-card">
        <div className="update-heading">
          <h2>TeleDrive</h2>
          {instalado && <span className="build-label">Installed · {instalado}</span>}
        </div>
        <p className="sub" role="status">{ocupado && percent === undefined && !a?.pronto ? 'Checking for updates…' : status}</p>
        {percent !== undefined && <progress aria-label="Download progress" value={percent} max={100} />}
        {erro && <p className="erro-inline" role="alert">{erro}</p>}
        <div className="acoes">
          <button className="prim" id="btBaixarAtualizacao" disabled={ocupado || percent !== undefined} onClick={acao}>
            {a?.pronto ? 'Install Update' : 'Check for updates'}
          </button>
          {a && <button className="sec" disabled={ocupado || percent !== undefined} onClick={() => ignorar(a.versao)}>Skip this version</button>}
          <button className="sec" onClick={() => void api.abrirAtualizacao()}>Release notes</button>
        </div>
      </div>
    </section>
  );
});
