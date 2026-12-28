import React, { memo } from 'react';
import type { Atividade, EnvioRecente } from '../api';
import { chamar, iguaisJson, useLoja } from '../store';
import { cx, duracao, fmt, quando, useAcao } from '../util';

/** Engine transfer types are Portuguese identifiers; show them in English. */
const TIPOS: Record<string, string> = { enviando: 'Uploading', baixando: 'Downloading' };
const ESTADOS: Partial<Record<Atividade['estado'], string>> = { pausada: 'Paused', fila: 'Waiting', cancelando: 'Cancelling' };
const RESULTADOS: Record<EnvioRecente['estado'], string> = { feito: 'Uploaded', cancelada: 'Cancelled', interrompida: 'Interrupted' };

const NENHUMA: Atividade[] = [];
const SEM_RECENTES: EnvioRecente[] = [];

function situacao(a: Atividade): string {
  const partes = [a.total ? `${fmt(a.done)} / ${fmt(a.total)}` : fmt(a.done)];
  if (a.estado === 'ativa' && a.velocidade > 0) {
    partes.push(`${fmt(a.velocidade)}/s`);
    if (a.total && a.total > a.done) partes.push(`${duracao((a.total - a.done) / a.velocidade)} left`);
  }
  return partes.join(' · ');
}

const perguntaCancelar = (a: Atividade) => (a.type === 'baixando'
  ? `Cancel downloading "${a.name}"? The program copying or opening it will show an error. The file stays in the drive.`
  : `Cancel uploading "${a.name}"? The copy waiting on this computer is deleted. If you moved the file here instead of copying it, that is the only copy.`);

function Linha({ a }: { a: Atividade }) {
  const [ocupada, executar] = useAcao();
  const pausada = a.estado === 'pausada';
  const travada = ocupada || a.estado === 'cancelando';
  const pct = a.total ? Math.min(100, (a.done / a.total) * 100) : 0;
  const alternar = () => executar(() => chamar(pausada ? 'continuarTransferencia' : 'pausarTransferencia', [a.id]));
  const cancelar = () => { if (window.confirm(perguntaCancelar(a))) void executar(() => chamar('cancelarTransferencia', [a.id])); };
  return (
    <div className={cx('item', pausada && 'pausada')} data-transferencia={a.id}>
      <span className="tipo">{ESTADOS[a.estado] ?? TIPOS[a.type] ?? a.type}</span>
      <span className="nome" title={a.path}>{a.name}</span>
      <span className="situacao">{situacao(a)}</span>
      <span className="item-botoes">
        <button className="sec" data-acao="pausar" disabled={travada} aria-label={`${pausada ? 'Resume' : 'Pause'} ${a.name}`} onClick={() => void alternar()}>{pausada ? '▶ Resume' : '⏸ Pause'}</button>
        <button className="sec" data-acao="cancelar" disabled={travada} aria-label={`Cancel ${a.name}`} onClick={cancelar}>Cancel</button>
      </span>
      <div className="barra"><i style={{ width: `${pct.toFixed(1)}%` }}></i></div>
    </div>
  );
}

function Recentes({ lista }: { lista: EnvioRecente[] }) {
  if (!lista.length) return null;
  return (
    <details id="enviosRecentes" className="recentes">
      <summary>Recent uploads ({lista.length})</summary>
      <ul>
        {lista.map((r) => (
          <li key={r.id}>
            <span className={cx('tipo', r.estado !== 'feito' && 'falha')}>{RESULTADOS[r.estado]}</span>
            <span className="nome" title={r.path}>{r.name}</span>
            <span className="situacao">{fmt(r.bytes)} · {quando(r.em)}</span>
          </li>
        ))}
      </ul>
      {lista.some((r) => r.estado === 'interrompida') && <p className="dica">Interrupted uploads are sent again automatically while the file is still in the drive.</p>}
      <button className="sec" id="btLimparRecentes" onClick={() => void chamar('limparRecentes', [])}>Clear list</button>
    </details>
  );
}

/** Transfers: the only part of the drive screen that changes on every progress tick. */
export const TransfersCard = memo(function TransfersCard({ visivel }: { visivel: boolean }) {
  const { lista, todas, recentes } = useLoja((l) => ({
    lista: (visivel && l.estado?.activity) || NENHUMA,
    todas: !!l.estado?.transferencias?.todas,
    recentes: (visivel && l.estado?.transferencias?.recentes) || SEM_RECENTES,
  }), iguaisJson);
  const [ocupado, executar] = useAcao();
  const pausadas = lista.filter((a) => a.estado === 'pausada').length;
  const correndo = lista.length - pausadas;
  const velocidade = (tipo: string) => lista.reduce((n, a) => n + (a.type === tipo ? a.velocidade || 0 : 0), 0);
  const [sobe, desce] = [velocidade('enviando'), velocidade('baixando')];
  const resumo = [correndo && `${correndo} running`, pausadas && `${pausadas} paused`, sobe && `↑ ${fmt(sobe)}/s`, desce && `↓ ${fmt(desce)}/s`].filter(Boolean).join(' · ');
  return (
    <div className="cartao">
      <div className="transf-topo">
        <h2>Transfers</h2>
        <span id="resumoTransf" className="situacao">{resumo}</span>
        <div className="acoes">
          <button className="sec" id="btPausarTudo" disabled={ocupado || (todas && !correndo)} onClick={() => void executar(() => chamar('pausarTudo', []))}>⏸ Pause all</button>
          <button className="sec" id="btContinuarTudo" disabled={ocupado || (!todas && !pausadas)} onClick={() => void executar(() => chamar('continuarTudo', []))}>▶ Resume all</button>
        </div>
      </div>
      <p id="avisoPausa" className={cx('info-inline', !todas && 'oculto')}>Uploads are paused, including new files you copy to the drive. They stay on this computer until you resume.</p>
      <div id="atividade" className="atividade">
        {lista.length ? lista.map((a) => <Linha key={a.id} a={a} />) : <p className="vazio">No transfers right now.</p>}
      </div>
      <Recentes lista={recentes} />
    </div>
  );
});
