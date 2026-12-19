import React, { memo, useEffect, useRef, useState } from 'react';
import type { Conversa, Pasta } from '../api';
import { chamar, iguaisJson, toast, useLoja } from '../store';
import { cx, quando, useAcao } from '../util';

const INTERVALOS: [number, string][] = [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [360, '6 hours'], [720, '12 hours'], [1440, 'Once a day']];
const ROTULO: Record<string, string> = { salvas: 'Saved Messages', canal: 'Channel', grupo: 'Group' };
const SEM_PASTAS: Pasta[] = [];

function LinhaPasta({ p }: { p: Pasta }) {
  const [trazendo, trazer] = useAcao();
  const [removendo, remover] = useAcao();
  const nome = p.path.slice(1);
  const aoTrazer = () => trazer(async () => {
    if (await chamar('reativarPasta', [p.chave])) toast('Folder back in the drive. The files show up as they load.');
  });
  const aoRemover = () => remover(async () => {
    if (!confirm(`Remove "${nome}" from this list? The Telegram channel is not touched: if it still exists with files, they stay there.`)) return;
    if (await chamar('esquecerPasta', [p.chave])) toast('Removed from the list.');
  });
  return (
    <div className="conv">
      <span className="t">{nome + (p.title && p.title !== nome ? `  (channel "${p.title}")` : '')}</span>
      <span className="tag">{p.apagado ? 'channel deleted on Telegram' : p.off ? 'out of the drive' : `${p.arquivos} file(s) · synced`}</span>
      {p.off && !p.apagado && <button className="sec" disabled={trazendo} onClick={aoTrazer}>Bring back</button>}
      {(p.off || p.apagado) && <button className="sec" disabled={removendo} onClick={aoRemover}>Remove from list</button>}
    </div>
  );
}

const Pastas = memo(function Pastas() {
  const lista = useLoja((l) => l.estado?.sync?.pastas ?? SEM_PASTAS, iguaisJson);
  return (
    <div className="convs" id="listaPastas">
      {lista.length
        ? lista.map((p) => <LinhaPasta key={p.chave} p={p} />)
        : <p className="vazio">No folders yet. Create a folder in the drive or a private channel on Telegram.</p>}
    </div>
  );
});

type Agenda = { modo: string; intervalo: string; horario: string };

export const SyncPanel = memo(function SyncPanel({ visivel }: { visivel: boolean }) {
  const sy = useLoja((l) => {
    const s = l.estado?.sync;
    const p = s?.progresso;
    return {
      tem: !!s,
      rodando: !!s?.rodando,
      progresso: p ? `Syncing "${p.conversa}"... ${p.vistos} checked, ${p.novos} new` : '',
      ultimo: s?.ultimo ?? null,
      marcadas: s?.marcadas ?? 0,
      auto: !!s?.auto,
      modo: s?.modo ?? 'intervalo',
      intervaloMin: s?.intervaloMin ?? 5,
      horario: s?.horario ?? '03:00',
      proxima: s?.proxima ?? null,
    };
  });

  // ----- status and schedule -----
  const [autoLocal, setAutoLocal] = useState<boolean | null>(null);
  const auto = autoLocal ?? sy.auto;
  const [agendaLocal, setAgendaLocal] = useState<Agenda | null>(null);   // non-null once the user edits it
  const agenda: Agenda = agendaLocal ?? { modo: sy.modo, intervalo: String(sy.intervaloMin), horario: sy.horario };
  const mexer = (campo: keyof Agenda) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setAgendaLocal({ ...agenda, [campo]: e.target.value });
  const intervalos = INTERVALOS.some(([m]) => m === Number(agenda.intervalo)) || !agenda.intervalo
    ? INTERVALOS : [...INTERVALOS, [Number(agenda.intervalo), `${agenda.intervalo} minutes`] as [number, string]];

  const status = !sy.tem ? 'Not synced yet.'
    : sy.rodando ? (sy.progresso || 'Syncing...')
    : sy.ultimo ? `Last sync: ${quando(sy.ultimo)} · ${sy.marcadas} chat(s) selected`
    : sy.marcadas ? `${sy.marcadas} chat(s) selected. Click Sync now.` : 'Not synced yet. Select the chats below and click Sync now.';
  const proxima = !sy.tem ? '' : !sy.auto ? 'Automatic sync is off.' : !sy.marcadas ? 'Select at least one chat for automatic sync to work.' : sy.proxima ? `Next sync: ${quando(Math.max(sy.proxima, Date.now()))}` : '';

  const mudarAuto = (v: boolean) => {
    setAutoLocal(v);
    void chamar('salvarSync', [{ conversas: [], auto: v }]).finally(() => setAutoLocal(null));
  };
  const [salvandoAgenda, salvarAgenda] = useAcao();
  const aoSalvarAgenda = () => salvarAgenda(async () => {
    const r = await chamar('salvarSync', [{ conversas: [], auto, modo: agenda.modo, intervaloMin: Number(agenda.intervalo), horario: agenda.horario }]);
    if (!r) return;
    setAgendaLocal(null);
    toast(agenda.modo === 'horario' ? `Schedule saved: every day at ${agenda.horario}.` : 'Schedule saved.');
  });

  // ----- chats to sync: loaded the first time the tab opens while signed in -----
  const [conversas, setConversasEstado] = useState<Conversa[] | null>(null);
  // Actions read the latest selection from the ref: two clicks in a row must not see a stale list.
  const atuais = useRef<Conversa[] | null>(null);
  const setConversas = (fn: Conversa[] | null | ((cs: Conversa[] | null) => Conversa[] | null)) => {
    atuais.current = typeof fn === 'function' ? fn(atuais.current) : fn;
    setConversasEstado(atuais.current);
  };
  const [aviso, setAviso] = useState('Open this tab while signed in to load your chats.');
  const [filtro, setFiltro] = useState('');
  useEffect(() => {
    if (!visivel || conversas) return;
    let vivo = true;
    setAviso('Loading your chats...');
    void chamar('conversas', []).then((r) => {
      if (!vivo) return;
      if (Array.isArray(r)) setConversas(r);
      else setAviso('Could not load the chats.');
    });
    return () => { vivo = false; };
  }, [visivel, conversas]);
  const escolha = () => (atuais.current || []).map(({ key, title, kind, ref, on }) => ({ key, title, kind, ref, on }));
  const marcar = (fn: (c: Conversa) => boolean) => setConversas((cs) => cs && cs.map((c) => ({ ...c, on: fn(c) })));
  const f = filtro.trim().toLowerCase();
  const filtradas = conversas ? conversas.filter((c) => !f || c.title.toLowerCase().includes(f)) : null;

  const [salvandoConv, salvarConv] = useAcao();
  const aoSalvarConv = () => salvarConv(async () => {
    if (atuais.current && await chamar('salvarSync', [{ conversas: escolha() }])) toast('Selection saved.');
  });
  const [sincronizando, sincronizar] = useAcao();
  const aoSincronizar = () => sincronizar(async () => {
    const cs = atuais.current;
    if (cs && !(await chamar('salvarSync', [{ conversas: escolha() }]))) return;
    if (cs && !cs.some((c) => c.on)) { toast('Select at least one chat.', true); return; }
    if (await chamar('sincronizar', [])) toast('Syncing... the files show up in the Telegram folder of the drive.');
  });
  const [buscando, buscar] = useAcao();
  const aoBuscar = () => buscar(async () => {
    const r = await chamar('buscarMudancas', []);
    if (r !== null) toast(r === true ? 'Changes from the other computer applied.' : 'Everything is already the same.');
  });

  return (
    <section id="telaSync" className={cx('tela', !visivel && 'oculto')}>
      <h1>Sync</h1>
      <p className="sub">Brings into the drive the files you already have on Telegram, organized into folders. Nothing is re-uploaded and no extra space is used.</p>
      <div className="cartao">
        <h2>How it looks in the drive</h2>
        <p className="dica caminho">Tele2Drive\Telegram\<b>Chat name</b>\Photos · Videos · Music · Documents · Programs · Archives · Other</p>
        <p className="dica">Deleting a file from that folder only removes it from the drive: the original message stays on Telegram. Stickers, GIFs, voice notes and round videos are left out.</p>
        <div className="sync-status" id="syncStatus">{status}</div>
        <div className={cx('barra', !sy.rodando && 'oculto')} id="syncBarra"><i className="anda"></i></div>
        <div className="acoes">
          <button className="prim" id="btSincronizar" disabled={sy.rodando || sincronizando} onClick={aoSincronizar}>Sync now</button>
        </div>
        <h2>Schedule</h2>
        <label className="chave"><input type="checkbox" id="optSyncAuto" checked={auto} onChange={(e) => mudarAuto(e.target.checked)} /> Sync automatically</label>
        <div className="linha" id="agenda">
          <label>When<select id="syncModo" value={agenda.modo} onChange={mexer('modo')}><option value="intervalo">At an interval</option><option value="horario">Every day at a time</option></select></label>
          <label id="lblIntervalo" className={cx(agenda.modo !== 'intervalo' && 'oculto')}>Interval<select id="syncIntervalo" value={agenda.intervalo} onChange={mexer('intervalo')}>
            {intervalos.map(([m, nome]) => <option key={m} value={String(m)}>{nome}</option>)}
          </select></label>
          <label id="lblHorario" className={cx(agenda.modo !== 'horario' && 'oculto')}>Time<input type="time" id="syncHorario" value={agenda.horario} onChange={mexer('horario')} /></label>
        </div>
        <div className="acoes"><button className="sec" id="btSalvarAgenda" disabled={salvandoAgenda} onClick={aoSalvarAgenda}>Save schedule</button></div>
        <p className="dica" id="syncProxima">{proxima}</p>
      </div>
      <div className="cartao">
        <h2>Folders = private channels</h2>
        <p className="dica">Every folder you create in the drive (outside the Telegram folder) becomes a <b>private channel</b> with the same name, and its files are stored there. And every private channel you create on Telegram, even from your phone, becomes a folder here. What you send in the channel shows up in the folder, and what you delete in the channel disappears from the folder. Renaming the folder renames the channel.</p>
        <p className="dica">Deleting the whole folder only removes it from the drive: the channel stays on Telegram, with everything, and you can bring it back here.</p>
        <Pastas />
      </div>
      <div className="cartao">
        <h2>Chats to sync</h2>
        <p className="dica">Pick where to bring files from (they go into the Telegram folder). Your private channels don't show up here because they already became folders.</p>
        <div className="linha">
          <input id="filtroConv" placeholder="Search chats..." spellCheck={false} value={filtro} onChange={(e) => setFiltro(e.target.value)} />
          <button className="sec" id="btMarcarMeus" onClick={() => marcar((c) => c.kind === 'salvas' || !!c.criador)}>Only mine</button>
          <button className="sec" id="btDesmarcar" onClick={() => marcar(() => false)}>Uncheck all</button>
        </div>
        <div className="convs" id="listaConv">
          {!filtradas ? <p className="vazio">{aviso}</p>
            : !filtradas.length ? <p className="vazio">No chats found.</p>
            : filtradas.map((c) => (
              <label className="conv" key={c.key}>
                <input type="checkbox" checked={c.on} onChange={(e) => { const on = e.target.checked; setConversas((cs) => cs && cs.map((x) => (x.key === c.key ? { ...x, on } : x))); }} />
                <span className="t">{c.title}</span>
                <span className="tag">{[ROTULO[c.kind], c.kind !== 'salvas' && c.criador ? 'yours' : '', c.jaSincronizada ? 'synced' : ''].filter(Boolean).join(' · ')}</span>
              </label>
            ))}
        </div>
        <div className="acoes"><button className="sec" id="btSalvarConv" disabled={salvandoConv} onClick={aoSalvarConv}>Save selection</button></div>
      </div>
      <div className="cartao">
        <h2>Other computers</h2>
        <p className="dica">Install Tele2Drive on the other computer and sign in with the <b>same account</b>. The drive shows up the same, with the same folders and files. What you change on one computer shows up on the other in about 1 minute.</p>
        <div className="acoes"><button className="sec" id="btBuscar" disabled={buscando} onClick={aoBuscar}>Check for changes now</button></div>
      </div>
    </section>
  );
});
