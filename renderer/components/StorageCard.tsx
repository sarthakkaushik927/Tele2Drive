import React, { useCallback, useEffect, useState } from 'react';
import type { CategoriaCache, UsoCache } from '../api';
import { chamar, toast } from '../store';
import { cx, fmt, num, useAcao } from '../util';

const CATEGORIAS: { chave: CategoriaCache; nome: string; ajuda: string }[] = [
  { chave: 'upload', nome: 'Upload cache', ajuda: 'Local copies of files going to or read from the drive.' },
  { chave: 'previas', nome: 'Read cache', ajuda: 'File beginnings used for icons and thumbnails.' },
  { chave: 'temporarios', nome: 'Temporary files', ajuda: 'Leftovers from transfers and old versions.' },
  { chave: 'atualizacoes', nome: 'Downloaded updates', ajuda: 'Installers and the copy of the previous version.' },
];
const TODAS: Record<CategoriaCache, boolean> = { upload: true, previas: true, temporarios: true, atualizacoes: true };
const arquivos = (n: number) => `${num(n)} file${n === 1 ? '' : 's'}`;

/** How much disk space each cache uses, with a button to clear each one or all of them. */
export function CartaoArmazenamento({ visivel }: { visivel: boolean }) {
  const [uso, setUso] = useState<UsoCache | null>(null);
  const [resultado, setResultado] = useState('');
  const [medindo, medir] = useAcao();
  const [limpando, limpar] = useAcao();

  const carregar = useCallback(async () => {
    const u = await chamar('usoCache', []);
    if (u && u !== true && u.upload) setUso(u);
  }, []);
  useEffect(() => { if (visivel) { setResultado(''); void medir(carregar); } }, [visivel, carregar, medir]);

  const aoLimpar = (o: Partial<Record<CategoriaCache, boolean>>) => limpar(async () => {
    setResultado('');
    const r = await chamar('limparCaches', [o]);
    if (!r || r === true) return;
    if (r.uso) setUso(r.uso);
    const partes = [`Freed ${fmt(r.liberados)}.`];
    if (r.pendentes) partes.push(`${arquivos(r.pendentes)} waiting to upload ${r.pendentes === 1 ? 'was' : 'were'} kept.`);
    if (r.atualizacaoEmUso) partes.push('The update being downloaded was kept.');
    setResultado(partes.join(' '));
    toast(partes.join(' '));
  });
  const aoLimparTudo = () => {
    const espera = uso?.upload.pendentes ? ` ${arquivos(uso.upload.pendentes)} waiting to upload will be kept.` : ' Files waiting to upload are always kept.';
    if (confirm(`Clear all caches on this computer?${espera} Your files on Telegram are not touched.`)) void aoLimpar(TODAS);
  };

  const pendentes = uso?.upload.pendentes ?? 0;
  return (
    <div className="cartao" id="cartaoUso">
      <div className="uso-topo">
        <div><h2>Used on this computer</h2><b className="uso-total" id="usoTotal">{uso ? fmt(uso.total) : medindo ? 'Measuring…' : '—'}</b></div>
        <div className="acoes">
          <button className="sec" id="btMedirUso" disabled={medindo || limpando} onClick={() => void medir(carregar)}>Refresh</button>
          <button className="prim" id="btLimparTudo" disabled={limpando || !uso} onClick={aoLimparTudo}>{limpando ? 'Clearing…' : 'Clear all caches'}</button>
        </div>
      </div>
      <p className="dica">Clearing only removes local copies. Files on Telegram stay where they are, and <b>files still waiting to upload are never deleted</b>.</p>
      <ul className="uso-lista" id="usoLista">
        {CATEGORIAS.map(({ chave, nome, ajuda }) => {
          const c = uso?.[chave];
          const pct = uso && uso.total ? Math.min(100, ((c?.bytes ?? 0) / uso.total) * 100) : 0;
          return (
            <li key={chave} data-uso={chave}>
              <div className="uso-nome"><b>{nome}</b><span className="dica">{ajuda}</span></div>
              <div className="uso-valor"><b>{c ? fmt(c.bytes) : '—'}</b><span className="dica">{c ? arquivos(c.arquivos) : ''}</span></div>
              <button className="sec" aria-label={`Clear ${nome.toLowerCase()}`} disabled={limpando || !c?.bytes} onClick={() => void aoLimpar({ [chave]: true })}>Clear</button>
              <div className="barra" aria-hidden="true"><i style={{ width: `${pct.toFixed(1)}%` }}></i></div>
            </li>
          );
        })}
      </ul>
      <p className={cx('info-inline', !pendentes && 'oculto')} id="usoPendentes">{arquivos(pendentes)} ({fmt(uso?.upload.pendentesBytes)}) waiting to upload. {pendentes === 1 ? 'It stays' : 'They stay'} on this computer until Telegram has {pendentes === 1 ? 'it' : 'them'}.</p>
      <p className="dica" id="usoResultado" role="status">{resultado}</p>
    </div>
  );
}
