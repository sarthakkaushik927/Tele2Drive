import React, { memo, useState } from 'react';
import { api, type Atividade } from '../api';
import { chamar, iguaisJson, logado, toast, useLoja } from '../store';
import { cx, fmt, num, useAcao } from '../util';
import { BETA } from './LoginPanel';

/** Engine transfer types are Portuguese identifiers; show them in English. */
const TIPOS: Record<string, string> = { enviando: 'Uploading', baixando: 'Downloading' };

const NENHUMA: Atividade[] = [];

/** Transfers list: the only part of the drive screen that changes on every progress tick. */
const Transferencias = memo(function Transferencias({ visivel }: { visivel: boolean }) {
  const lista = useLoja((l) => (visivel && l.estado ? l.estado.activity : NENHUMA), iguaisJson);
  if (!lista.length) return <div id="atividade" className="atividade"><p className="vazio">No transfers right now.</p></div>;
  return (
    <div id="atividade" className="atividade">
      {lista.map((a, i) => {
        const pct = a.total ? Math.min(100, (a.done / a.total) * 100) : 0;
        return (
          <div className="item" key={`${a.type}:${a.name}:${i}`}>
            <span className="tipo">{TIPOS[a.type] ?? a.type}</span>
            <span className="nome">{a.name}</span>
            <span>{a.total ? `${fmt(a.done)} / ${fmt(a.total)}` : fmt(a.done)}</span>
            <div className="barra"><i style={{ width: `${pct.toFixed(1)}%` }}></i></div>
          </div>
        );
      })}
    </div>
  );
});

export const DrivePanel = memo(function DrivePanel({ visivel }: { visivel: boolean }) {
  const v = useLoja((l) => {
    const s = l.estado;
    const m = s?.mounted ?? null;
    return {
      logado: logado(s),
      letraMontada: m?.letter ?? null,
      caminho: m?.path ?? '',
      modo: m ? (m.mode === 'rclone' ? 'Full' : 'Native') : '—',
      windows: !s?.platform || s.platform === 'win32',
      bytes: s?.stats.bytes ?? 0,
      arquivos: s?.stats.files ?? 0,
      pastas: s?.stats.dirs ?? 0,
      letraPadrao: s?.letter ?? '',
      livres: (s?.freeLetters ?? []).join(),
      winfsp: s ? s.winfsp : true,
    };
  });
  const [escolhida, setEscolhida] = useState('');
  const [montando, montar] = useAcao();
  const [desmontando, desmontar] = useAcao();
  const [instalando, instalar] = useAcao();

  const montado = v.letraMontada !== null;
  const letras = [...new Set([...(montado ? [v.letraMontada as string] : []), ...(v.livres ? v.livres.split(',') : [])])].sort();
  const preferida = montado ? (v.letraMontada as string) : (escolhida || v.letraPadrao);
  const letra = letras.includes(preferida) ? preferida : (letras.includes(v.letraPadrao) ? v.letraPadrao : letras[letras.length - 1] || '');

  const aoMontar = () => montar(async () => {
    toast('Mounting the drive...');
    if (await chamar('montar', [letra])) toast('Drive mounted! Open your file manager.');
  });
  const aoInstalar = () => instalar(async () => {
    toast('Installing WinFsp... confirm the Windows prompt.');
    if (await chamar('instalarWinfsp', [])) toast('WinFsp installed! The drive now accepts files of any size.');
  });

  return (
    <section id="telaUnidade" className={cx('tela', !visivel && 'oculto')}>
      {BETA}
      <div className={cx('disco', montado && 'montado')} id="disco">
        <div className="disco-icone" aria-hidden="true">{v.windows ? `${montado ? v.letraMontada : letra}:` : '/'}</div>
        <div className="disco-info">
          <h1 id="discoTitulo">{montado && v.windows ? `TeleDrive (${v.letraMontada}:)` : 'TeleDrive'}</h1>
          <p id="discoSub" className="sub">{montado ? `Mounted — ${v.caminho || 'open your file manager'}` : (v.logado ? 'Ready to mount' : 'Disconnected')}</p>
        </div>
        <div className="disco-acoes">
          <label className={cx('letra', !v.windows && 'oculto')}>Letter
            <select id="letra" value={letra} disabled={montado} onChange={(e) => setEscolhida(e.target.value)} onFocus={() => void api.letras()}>
              {letras.map((L) => <option key={L} value={L}>{L}:</option>)}
            </select>
          </label>
          <button className={cx('prim', montado && 'oculto')} id="btMontar" disabled={montando} onClick={aoMontar}>Mount drive</button>
          <button className={cx('sec', !montado && 'oculto')} id="btAbrir" onClick={() => void api.abrirUnidade()}>Open in Explorer</button>
          <button className={cx('sec', !montado && 'oculto')} id="btDesmontar" disabled={desmontando} onClick={() => desmontar(() => chamar('desmontar', []))}>Unmount</button>
        </div>
      </div>

      <div className="grade">
        <div className="numero"><b id="nArq">{num(v.arquivos)}</b><span>files</span></div>
        <div className="numero"><b id="nPastas">{num(v.pastas)}</b><span>folders</span></div>
        <div className="numero"><b id="nUso">{fmt(v.bytes)}</b><span>on Telegram</span></div>
        <div className="numero"><b id="nModo">{v.modo}</b><span>mode</span></div>
      </div>

      <div className="cartao">
        <h2>Transfers</h2>
        <Transferencias visivel={visivel} />
      </div>
      <div className={cx('aviso', (!v.windows || v.winfsp) && 'oculto')} id="avisoWinfsp">
        <span>The <b>WinFsp</b> component is missing: without it the drive only accepts files up to 50 MB. It ships with TeleDrive, just install it (Windows will ask for permission).</span>
        <button className="prim" id="btWinfsp" disabled={instalando} onClick={aoInstalar}>Install WinFsp</button>
      </div>
    </section>
  );
});
